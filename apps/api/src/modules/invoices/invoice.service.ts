/**
 * Issuing and cancelling (system-design §7.1, §7.2). Issuing is one transaction: the series row is
 * locked, so numbers have no gaps and no duplicates, and everything written for the invoice
 * commits or rolls back with the number.
 *
 * Lock order everywhere: the draft or invoice row, then the series row, then the audit chain head.
 */
import { randomInt } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { blindIndex, contentHash, decryptField, encryptField } from '@eirs/crypto';
import { invoiceContentHash, withTxRetry, type TenantClient } from '@eirs/db';
import { AppError, Dec, manilaDate, Money, uuidv7, type ProductFlag } from '@eirs/shared';
import { compute, TaxInputError, type TaxLine, type TaxResult } from '@eirs/tax-engine';
import { AuditService } from '../../common/audit.service.js';
import { CONFIG, type AppConfig } from '../../config.js';
import { loadTaxContext } from '../tax/tax-context.js';
import { lockDraft, type Actor } from './drafts.service.js';
import { CLAIM_REASONS } from './invoice.schema.js';

/** Waiting for a turn on a busy series is expected; failing the sale for it is not. */
export const ISSUE_TX = {
  isolationLevel: 'ReadCommitted',
  maxWait: 30_000,
  timeout: 15_000,
} as const;

const EIS_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

/** YYYYMMDD + EIS certificate number (8) + 8 random characters (BIR API guide). */
export function eisUniqueId(date: string, certNumber: string): string {
  let random = '';
  for (let i = 0; i < 8; i++) random += EIS_ALPHABET.charAt(randomInt(EIS_ALPHABET.length));
  return `${date.replaceAll('-', '')}${certNumber}${random}`;
}

export function formatSerial(prefix: string, n: bigint, padding: number): string {
  return `${prefix}${n.toString().padStart(padding, '0')}`;
}

const joinAddress = (...parts: (string | null)[]) => parts.filter(Boolean).join(', ');

export interface IssueOptions {
  expectedTotalDue?: string;
}

@Injectable()
export class InvoiceService {
  /** How long an issue may wait for its turn; tests of heavy contention raise it. */
  txOptions: { isolationLevel: 'ReadCommitted'; maxWait: number; timeout: number } = ISSUE_TX;

  constructor(
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(CONFIG) private readonly cfg: AppConfig,
  ) {}

  /** Turns a draft into an invoice and returns its ID. */
  issue(db: TenantClient, actor: Actor, draftId: string, opts: IssueOptions = {}): Promise<string> {
    const { companyId, userId } = actor;
    return withTxRetry(() =>
      db.$transaction(async (tx) => {
        await lockDraft(tx, actor, draftId);
        const draft = await tx.invoiceDraft.findUniqueOrThrow({
          where: { id: draftId },
          include: {
            items: { orderBy: { lineNo: 'asc' } },
            claims: { orderBy: { claimNo: 'asc' } },
          },
        });
        const company = await tx.company.findUniqueOrThrow({ where: { id: companyId } });
        if (company.accessMode !== 'active') throw new AppError('COMPANY_READ_ONLY');
        if (!company.eisCertNumber) {
          throw new AppError(
            'BIR_NOT_CONFIGURED',
            undefined,
            'Enter the EIS certificate number under Settings → Company before issuing.',
          );
        }
        const branch = await tx.branch.findUniqueOrThrow({ where: { id: draft.branchId } });
        if (branch.status !== 'active') {
          throw new AppError('CONFLICT', 'branchId', 'This branch is not active.');
        }

        const now = new Date();
        const today = manilaDate(now);
        const productIds = draft.items.flatMap((l) => (l.productId ? [l.productId] : []));
        const products = new Map(
          (await tx.product.findMany({ where: { id: { in: productIds } } })).map((p) => [p.id, p]),
        );
        const taxLines: TaxLine[] = draft.items.map((l) => ({
          qty: l.qty.toString(),
          unitPrice: l.unitPrice.toString(),
          priceIncludesVat: l.priceIncludesVat,
          taxType: l.taxType,
          lineDiscount: l.lineDiscount.toString(),
          flags: l.productId ? (products.get(l.productId)!.discountFlags as ProductFlag[]) : [],
        }));
        const tax = await loadTaxContext(tx, today);
        let result: TaxResult;
        try {
          result = compute({
            vatRegistered: company.vatRegistered,
            vatRate: tax.vatRate,
            rules: tax.rules,
            lines: taxLines,
            claims: draft.claims.map((c) => ({
              category: c.category,
              lineNos: c.lineNos as number[],
              diners: c.diners ?? undefined,
            })),
          });
        } catch (e) {
          if (e instanceof TaxInputError) {
            throw new AppError('VALIDATION_FAILED', 'lines', e.message);
          }
          throw e;
        }
        const totals = result.totals;
        const due = Money.parse(totals.totalDue);
        if (!due.decimal.gt(0)) {
          throw new AppError('VALIDATION_FAILED', 'lines', 'The total due must be above zero.');
        }
        if (
          opts.expectedTotalDue !== undefined &&
          !Money.parse(opts.expectedTotalDue).decimal.equals(due.decimal)
        ) {
          throw new AppError(
            'TOTALS_MISMATCH',
            'expectedTotalDue',
            `The total is now ${totals.totalDue}. Check the draft and issue again.`,
          );
        }

        // A claim that gave nothing is refused, except when a promo was the better price: then
        // the sale is not a discounted sale and the holder's details are not kept.
        const applied = draft.claims.flatMap((c, i) => {
          const r = result.claims[i]!;
          const skipped = new Set(r.notApplied.map((n) => n.lineNo));
          const lineNos = (c.lineNos as number[]).filter((n) => !skipped.has(n));
          if (lineNos.length > 0) return [{ claim: c, amounts: r, lineNos }];
          const why = r.notApplied.find((n) => n.reason !== 'promo_better');
          if (why) {
            throw new AppError(
              'VALIDATION_FAILED',
              `claims.${i}`,
              `The ${c.category} claim does not apply to line ${why.lineNo}: ${CLAIM_REASONS[why.reason]}.`,
            );
          }
          return [];
        });

        // ── the number ──
        type SeriesRow = {
          id: string;
          prefix: string;
          padding: number;
          start_number: bigint;
          next_number: bigint;
          end_number: bigint | null;
          first_used_at: Date | null;
        };
        const [series] = await tx.$queryRaw<SeriesRow[]>`
          SELECT id, prefix, padding, start_number, next_number, end_number, first_used_at
          FROM document_series
          WHERE company_id = ${companyId} AND branch_id = ${branch.id}
            AND doc_type = 'INVOICE' AND status = 'active'
          FOR UPDATE`;
        if (!series) throw new AppError('SERIES_NOT_SET');
        const number = BigInt(series.next_number);
        if (series.end_number !== null && number > BigInt(series.end_number)) {
          throw new AppError('SERIES_EXHAUSTED');
        }
        const padding = Number(series.padding);
        const format = (n: bigint) => formatSerial(series.prefix, n, padding);

        // ── buyer snapshot ──
        const id = uuidv7();
        const draftTin = draft.buyerTinEnc
          ? decryptField(this.cfg.fieldKeys, Buffer.from(draft.buyerTinEnc), {
              companyId,
              table: 'invoice_drafts',
              column: 'buyer_tin',
              rowId: draft.id,
            })
          : null;
        let buyer = {
          customerId: null as string | null,
          name: draft.buyerName,
          address: draft.buyerAddress,
          branchCode: draft.buyerBranchCode,
          tin: draftTin,
        };
        if (draft.customerId) {
          const c = await tx.customer.findUniqueOrThrow({ where: { id: draft.customerId } });
          buyer = {
            customerId: c.id,
            name: c.name,
            address: joinAddress(c.addressLine, c.barangay, c.city, c.province, c.zip) || null,
            branchCode: c.branchCode,
            tin: c.tinEnc
              ? decryptField(this.cfg.fieldKeys, Buffer.from(c.tinEnc), {
                  companyId,
                  table: 'customers',
                  column: 'tin',
                  rowId: c.id,
                })
              : null,
          };
        }
        // RR 7-2024: a VAT sale of 1,000 or more to a VAT-registered buyer names the buyer.
        if (
          company.vatRegistered &&
          buyer.tin &&
          due.decimal.gte(1000) &&
          (!buyer.name || !buyer.address)
        ) {
          throw new AppError(
            'VALIDATION_FAILED',
            'buyerName',
            "A sale of 1,000 or more to a buyer with a TIN needs the buyer's name and address.",
          );
        }

        const invoice = {
          id,
          companyId,
          branchId: branch.id,
          docType: 'INVOICE' as const,
          serialNumber: number,
          serialNo: format(number),
          source: 'screen' as const,
          posReference: null,
          requestHash: null,
          apiClientId: null,
          replacesManualInvoiceNo: null,
          replacesManualInvoiceDate: null,
          saleAt: now,
          issuedAt: now,
          referencesInvoiceId: null,
          sellerRegisteredName: company.registeredName,
          sellerTradeName: company.tradeName,
          sellerBusinessStyle: company.businessStyle,
          sellerTin: company.tin,
          sellerBranchCode: branch.branchCode,
          sellerAddress: joinAddress(
            branch.addressLine,
            branch.barangay,
            branch.city,
            branch.province,
            branch.zip,
          ),
          sellerVatRegistered: company.vatRegistered,
          permitNo: company.acknowledgementCertNo ?? company.ptiNumber,
          permitDate: company.acknowledgementCertNo
            ? company.acknowledgementCertDate
            : company.ptiDate,
          seriesFrom: format(BigInt(series.start_number)),
          seriesTo: series.end_number === null ? null : format(BigInt(series.end_number)),
          customerId: buyer.customerId,
          buyerName: buyer.name,
          buyerAddress: buyer.address,
          buyerBranchCode: buyer.tin ? (buyer.branchCode ?? '00000') : null,
          buyerTinEnc: buyer.tin
            ? encryptField(this.cfg.fieldKeys, buyer.tin, {
                companyId,
                table: 'invoices',
                column: 'buyer_tin',
                rowId: id,
              })
            : null,
          // Same input as customers.tin, so a buyer can be found across both.
          buyerTinBidx: buyer.tin
            ? blindIndex(this.cfg.blindIndexKey, `${companyId}|customers.tin|${buyer.tin}`)
            : null,
          notes: draft.notes,
          grossAmount: totals.gross,
          regularDiscount: totals.regularDiscount,
          specialDiscount: totals.specialDiscount,
          vatRemoved: totals.vatRemoved,
          vatableSales: totals.vatableSales,
          vatAmount: totals.vatAmount,
          vatExemptSales: totals.vatExemptSales,
          zeroRatedSales: totals.zeroRatedSales,
          totalAmountDue: totals.totalDue,
          vatRate: tax.vatRate,
          softwareVersion: this.cfg.softwareVersion,
          softwareRelease: this.cfg.release,
          createdAt: now,
          createdBy: userId,
        };

        const items = draft.items.map((l, i) => {
          const r = result.lines[i]!;
          return {
            id: uuidv7(),
            lineNo: l.lineNo,
            productId: l.productId,
            productCode: l.productId ? products.get(l.productId)!.code : null,
            description: l.description,
            unit: l.unit,
            qty: l.qty.toString(),
            unitPrice: l.unitPrice.toString(),
            priceIncludesVat: l.priceIncludesVat,
            taxType: l.taxType,
            // What was actually taken off: a special discount can replace the promo.
            lineDiscount: r.regularDiscount,
            specialDiscount: r.specialDiscount,
            vatableAmount: r.vatableSales,
            vatAmount: r.vatAmount,
            exemptAmount: r.vatExemptSales,
            zeroRatedAmount: r.zeroRatedSales,
            lineTotal: r.total,
          };
        });

        const claims = applied.map(({ claim, amounts, lineNos }, i) => {
          const claimId = uuidv7();
          const reseal = (column: string, value: Uint8Array) => {
            const plain = decryptField(this.cfg.fieldKeys, Buffer.from(value), {
              companyId,
              table: 'invoice_draft_claims',
              column,
              rowId: claim.id,
            });
            return encryptField(this.cfg.fieldKeys, plain, {
              companyId,
              table: 'invoice_discount_claims',
              column,
              rowId: claimId,
            });
          };
          return {
            id: claimId,
            claimNo: i + 1,
            category: claim.category,
            idType: claim.idType,
            idNumberEnc: reseal('id_number', claim.idNumberEnc),
            holderNameEnc: reseal('holder_name', claim.holderNameEnc),
            childNameEnc: claim.childNameEnc ? reseal('child_name', claim.childNameEnc) : null,
            diners: claim.diners,
            grossAmount: amounts.gross,
            discountAmount: amounts.discount,
            vatRemoved: amounts.vatRemoved,
            exemptSales: amounts.exemptSales,
            netAmount: amounts.total,
            lineNos,
          };
        });

        const hash = invoiceContentHash(invoice, items, claims);
        await tx.invoice.create({ data: { ...invoice, contentHash: hash } });
        await tx.invoiceItem.createMany({
          data: items.map((r) => ({ ...r, companyId, invoiceId: id })),
        });
        if (claims.length > 0) {
          await tx.invoiceDiscountClaim.createMany({
            data: claims.map((r) => ({ ...r, companyId, invoiceId: id, createdAt: now })),
          });
        }

        // ── one BIR e-document for each transaction class on the invoice ──
        const classes = [
          { transClass: '01', sales: totals.vatableSales, vat: totals.vatAmount },
          { transClass: '02', sales: totals.zeroRatedSales, vat: '0.00' },
          { transClass: '03', sales: totals.vatExemptSales, vat: '0.00' },
        ].filter((c) => new Dec(c.sales).gt(0));
        await tx.eisDocument.createMany({
          data: classes.map((c) => {
            const eisId = eisUniqueId(today, company.eisCertNumber!);
            const total = Money.sum([Money.parse(c.sales), Money.parse(c.vat)]).toString();
            return {
              id: uuidv7(),
              companyId,
              documentType: 'invoice' as const,
              documentId: id,
              transClass: c.transClass,
              eisUniqueId: eisId,
              salesAmount: c.sales,
              vatAmount: c.vat,
              totalAmount: total,
              contentHash: contentHash({
                invoice: hash.toString('hex'),
                eisUniqueId: eisId,
                transClass: c.transClass,
                sales: c.sales,
                vat: c.vat,
                total,
              }),
              createdAt: now,
            };
          }),
        });

        await tx.documentSeries.update({
          where: { id: series.id },
          data: {
            nextNumber: number + 1n,
            firstUsedAt: series.first_used_at ?? now,
            updatedBy: userId,
          },
        });
        await tx.invoiceDraft.update({
          where: { id: draft.id },
          data: { status: 'issued', invoiceId: id, updatedBy: userId },
        });
        await this.audit.record(tx, {
          companyId,
          module: 'invoices',
          action: 'invoice.issue',
          entityType: 'invoice',
          entityId: id,
          after: {
            serialNo: invoice.serialNo,
            branchId: branch.id,
            totalAmountDue: totals.totalDue,
            claims: claims.map((c) => c.category),
            contentHash: hash.toString('hex'),
          },
        });
        return id;
      }, this.txOptions),
    );
  }

  /** The number stays used. Once BIR has a document, the correction is a credit memo. */
  cancel(db: TenantClient, actor: Actor, id: string, reason: string): Promise<void> {
    const { companyId, userId } = actor;
    return withTxRetry(() =>
      db.$transaction(async (tx) => {
        type Row = { status: string; branch_id: string; serial_no: string };
        const [row] = await tx.$queryRaw<Row[]>`
          SELECT status, branch_id, serial_no FROM invoices
          WHERE id = ${id} AND company_id = ${companyId} FOR UPDATE`;
        if (!row || (actor.branchLimit && row.branch_id !== actor.branchLimit)) {
          throw new AppError('NOT_FOUND');
        }
        if (row.status === 'cancelled') throw new AppError('DOCUMENT_ALREADY_CANCELLED');
        const sent = await tx.eisDocument.count({
          where: { documentType: 'invoice', documentId: id, status: { not: 'pending' } },
        });
        if (sent > 0) throw new AppError('CANCEL_NOT_ALLOWED');

        const now = new Date();
        await tx.cancellation.create({
          data: {
            id: uuidv7(),
            companyId,
            documentType: 'invoice',
            documentId: id,
            reason,
            cancelledBy: userId,
            cancelledAt: now,
          },
        });
        await tx.invoice.update({
          where: { id },
          data: { status: 'cancelled', statusChangedAt: now, statusChangedBy: userId },
        });
        await this.audit.record(tx, {
          companyId,
          module: 'invoices',
          action: 'invoice.cancel',
          entityType: 'invoice',
          entityId: id,
          before: { status: 'issued' },
          after: { status: 'cancelled', serialNo: row.serial_no, reason },
        });
      }, this.txOptions),
    );
  }
}
