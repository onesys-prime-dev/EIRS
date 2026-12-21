/**
 * Credit memos (system-design §7.2). Numbered and locked like invoices. Each line is a share of
 * what the invoice line charged, so a memo can never exceed what is left of it.
 *
 * Lock order: the invoice row, then the memo row or the series row, then the audit chain head.
 */
import { Inject, Injectable } from '@nestjs/common';
import {
  invoiceUnchanged,
  memoContentHash,
  withTxRetry,
  type TenantClient,
  resolveDocumentAlerts,
} from '@eirs/db';
import { AppError, manilaDate, Money, uuidv7 } from '@eirs/shared';
import { creditShare, TaxInputError, type CreditShare } from '@eirs/tax-engine';
import { AuditService } from '../../common/audit.service.js';
import { CONFIG, type AppConfig } from '../../config.js';
import type { Actor } from '../invoices/drafts.service.js';
import { birAllowsCancel, createEisDocuments } from '../invoices/eis-documents.js';
import { ISSUE_TX } from '../invoices/invoice.service.js';
import { lockSeries } from '../invoices/numbering.js';
import type { MemoInput } from './memo.schema.js';
import { remainingByItem } from './remaining.js';

type Tx = Pick<TenantClient, '$queryRaw'>;

/** Locks the invoice so two memos, or a memo and a cancellation, cannot run at once. */
async function lockInvoice(tx: Tx, actor: Actor, id: string): Promise<{ status: string }> {
  const [row] = await tx.$queryRaw<{ status: string; branch_id: string }[]>`
    SELECT status, branch_id FROM invoices
    WHERE id = ${id} AND company_id = ${actor.companyId} FOR UPDATE`;
  if (!row || (actor.branchLimit && row.branch_id !== actor.branchLimit)) {
    throw new AppError('NOT_FOUND');
  }
  return row;
}

type Reader = Pick<TenantClient, 'invoice' | 'memoItem'>;

/** What a memo for these lines would credit. The same code serves the preview and the issue. */
async function computeCredit(db: Reader, invoiceId: string, requested: MemoInput['lines']) {
  const invoice = await db.invoice.findUniqueOrThrow({
    where: { id: invoiceId },
    include: {
      items: { orderBy: { lineNo: 'asc' } },
      claims: { orderBy: { claimNo: 'asc' } },
    },
  });
  const { items, claims, ...header } = invoice;
  if (!invoiceUnchanged(header, items, claims)) {
    throw new AppError(
      'INTERNAL',
      undefined,
      'This invoice record does not match what was issued. Contact support.',
    );
  }

  const remaining = await remainingByItem(db, items);
  const lines = requested.map((l, i) => {
    const item = items.find((x) => x.lineNo === l.lineNo);
    if (!item) {
      throw new AppError('VALIDATION_FAILED', `lines.${i}`, `There is no line ${l.lineNo}.`);
    }
    const left = remaining.get(item.id)!;
    let share: CreditShare;
    try {
      share = creditShare(
        left.amounts,
        left.qty,
        'qty' in l ? { qty: l.qty } : { amount: l.amount },
      );
    } catch (e) {
      if (e instanceof TaxInputError) {
        throw new AppError('VALIDATION_FAILED', `lines.${i}`, `Line ${l.lineNo}: ${e.message}.`);
      }
      throw e;
    }
    return { item, share };
  });

  const sum = (k: keyof CreditShare) =>
    Money.sum(lines.map((l) => Money.parse(l.share[k]))).toString();
  const totals = {
    regularDiscount: sum('regularDiscount'),
    specialDiscount: sum('specialDiscount'),
    vatableSales: sum('vatableSales'),
    vatAmount: sum('vatAmount'),
    vatExemptSales: sum('vatExemptSales'),
    zeroRatedSales: sum('zeroRatedSales'),
    totalAmount: sum('total'),
  };
  if (Money.parse(totals.totalAmount).isZero()) {
    throw new AppError('VALIDATION_FAILED', 'lines', 'There is nothing to credit.');
  }
  return { invoice, lines, totals };
}

@Injectable()
export class MemoService {
  constructor(
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(CONFIG) private readonly cfg: AppConfig,
  ) {}

  /** The lines and totals a memo would have, without saving anything. */
  async preview(db: TenantClient, actor: Actor, invoiceId: string, lines: MemoInput['lines']) {
    const found = await db.invoice.findUnique({
      where: { id: invoiceId },
      select: { branchId: true, status: true },
    });
    if (!found || (actor.branchLimit && found.branchId !== actor.branchLimit)) {
      throw new AppError('NOT_FOUND');
    }
    if (found.status !== 'issued') throw new AppError('DOCUMENT_ALREADY_CANCELLED');
    const r = await computeCredit(db, invoiceId, lines);
    return {
      lines: r.lines.map((l) => ({ lineNo: l.item.lineNo, total: l.share.total })),
      totals: r.totals,
    };
  }

  /** Issues a credit memo against an invoice and returns its ID. */
  issue(
    db: TenantClient,
    actor: Actor,
    invoiceId: string,
    input: MemoInput,
    /** Set by the client API, so a repeated request does not credit twice. */
    reference?: { posReference: string; requestHash: Buffer<ArrayBuffer> },
  ): Promise<string> {
    const { companyId, userId } = actor;
    return withTxRetry(() =>
      db.$transaction(async (tx) => {
        const locked = await lockInvoice(tx, actor, invoiceId);
        if (locked.status !== 'issued') throw new AppError('DOCUMENT_ALREADY_CANCELLED');
        const company = await tx.company.findUniqueOrThrow({ where: { id: companyId } });
        if (company.accessMode !== 'active') throw new AppError('COMPANY_READ_ONLY');
        if (!company.eisCertNumber) {
          throw new AppError(
            'BIR_NOT_CONFIGURED',
            undefined,
            'Enter the EIS certificate number under Settings → Company before issuing.',
          );
        }
        const { invoice, lines, totals } = await computeCredit(tx, invoiceId, input.lines);
        if (
          input.expectedTotal !== undefined &&
          !Money.parse(input.expectedTotal).equals(Money.parse(totals.totalAmount))
        ) {
          throw new AppError(
            'TOTALS_MISMATCH',
            'expectedTotal',
            `The total is now ${totals.totalAmount}. Check the memo and issue again.`,
          );
        }

        const series = await lockSeries(tx, actor, invoice.branchId, 'CREDIT_MEMO');
        const now = new Date();
        const id = uuidv7();
        const memo = {
          id,
          companyId,
          branchId: invoice.branchId,
          docType: 'CREDIT_MEMO' as const,
          serialNumber: series.number,
          serialNo: series.serialNo,
          memoType: 'CREDIT' as const,
          invoiceId,
          reasonCode: input.reasonCode,
          reason: input.reason,
          issuedAt: now,
          permitNo: company.acknowledgementCertNo ?? company.ptiNumber,
          permitDate: company.acknowledgementCertNo
            ? company.acknowledgementCertDate
            : company.ptiDate,
          seriesFrom: series.seriesFrom,
          seriesTo: series.seriesTo,
          ...totals,
          softwareVersion: this.cfg.softwareVersion,
          softwareRelease: this.cfg.release,
          createdAt: now,
          createdBy: userId,
        };
        const rows = lines.map(({ item, share }, i) => ({
          id: uuidv7(),
          lineNo: i + 1,
          invoiceItemId: item.id,
          description: item.description,
          unit: item.unit,
          qty: share.qty,
          unitPrice: item.unitPrice.toString(),
          taxType: item.taxType,
          regularDiscount: share.regularDiscount,
          specialDiscount: share.specialDiscount,
          vatableAmount: share.vatableSales,
          vatAmount: share.vatAmount,
          exemptAmount: share.vatExemptSales,
          zeroRatedAmount: share.zeroRatedSales,
          lineTotal: share.total,
        }));
        const hash = memoContentHash(memo, rows);
        await tx.memo.create({ data: { ...memo, ...reference, contentHash: hash } });
        await tx.memoItem.createMany({
          data: rows.map((r) => ({ ...r, companyId, memoId: id })),
        });

        const originals = await tx.eisDocument.findMany({
          where: { documentType: 'invoice', documentId: invoiceId },
        });
        await createEisDocuments(tx, {
          companyId,
          documentType: 'memo',
          documentId: id,
          documentHash: hash,
          certNumber: company.eisCertNumber,
          date: manilaDate(now),
          now,
          amounts: totals,
          originals: new Map(originals.map((o) => [o.transClass, o.eisUniqueId])),
        });
        await series.use(now);
        await this.audit.record(tx, {
          companyId,
          module: 'memos',
          action: 'memo.issue',
          entityType: 'memo',
          entityId: id,
          after: {
            serialNo: memo.serialNo,
            invoiceSerialNo: invoice.serialNo,
            totalAmount: totals.totalAmount,
            reasonCode: input.reasonCode,
            contentHash: hash.toString('hex'),
          },
        });
        return id;
      }, ISSUE_TX),
    );
  }

  /** Allowed until BIR has the memo. The number stays used; the amounts can be credited again. */
  cancel(db: TenantClient, actor: Actor, id: string, reason: string): Promise<void> {
    const { companyId, userId } = actor;
    return withTxRetry(() =>
      db.$transaction(async (tx) => {
        const found = await tx.memo.findUnique({ where: { id }, select: { invoiceId: true } });
        if (!found) throw new AppError('NOT_FOUND');
        await lockInvoice(tx, actor, found.invoiceId);
        const [row] = await tx.$queryRaw<{ status: string; serial_no: string }[]>`
          SELECT status, serial_no FROM memos
          WHERE id = ${id} AND company_id = ${companyId} FOR UPDATE`;
        if (row!.status === 'cancelled') throw new AppError('DOCUMENT_ALREADY_CANCELLED');
        if (!(await birAllowsCancel(tx, companyId, 'memo', id))) {
          throw new AppError('CANCEL_NOT_ALLOWED');
        }

        const now = new Date();
        // Alerts about sending this document have nothing left to ask of anyone.
        const eis = await tx.eisDocument.findMany({
          where: { documentType: 'memo', documentId: id },
          select: { id: true },
        });
        await resolveDocumentAlerts(
          tx,
          companyId,
          eis.map((e) => e.id),
          now,
        );
        await tx.cancellation.create({
          data: {
            id: uuidv7(),
            companyId,
            documentType: 'memo',
            documentId: id,
            reason,
            cancelledBy: userId,
            cancelledAt: now,
          },
        });
        await tx.memo.update({
          where: { id },
          data: { status: 'cancelled', statusChangedAt: now, statusChangedBy: userId },
        });
        await this.audit.record(tx, {
          companyId,
          module: 'memos',
          action: 'memo.cancel',
          entityType: 'memo',
          entityId: id,
          before: { status: 'issued' },
          after: { status: 'cancelled', serialNo: row!.serial_no, reason },
        });
      }, ISSUE_TX),
    );
  }
}
