/** Drafts: what will be issued, editable until then (system-design §7.1). */
import { Inject, Injectable } from '@nestjs/common';
import { decryptField, encryptField, normalizeTin } from '@eirs/crypto';
import { withTxRetry, type TenantClient } from '@eirs/db';
import { AppError, Dec, formatQty, manilaDate, uuidv7, type ProductFlag } from '@eirs/shared';
import { compute, TaxInputError, type TaxLine } from '@eirs/tax-engine';
import { AuditService } from '../../common/audit.service.js';
import { CONFIG, type AppConfig } from '../../config.js';
import { loadTaxContext } from '../tax/tax-context.js';
import type { DraftInput } from './invoice.schema.js';

/** Who is acting, and the branch they are limited to (if any). */
export interface Actor {
  companyId: string;
  userId: string;
  branchLimit: string | null;
}

const dec = (v: { toString(): string }) => formatQty(new Dec(v.toString()));

@Injectable()
export class DraftsService {
  constructor(
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(CONFIG) private readonly cfg: AppConfig,
  ) {}

  private seal(companyId: string, table: string, column: string, rowId: string, value: string) {
    return encryptField(this.cfg.fieldKeys, value, { companyId, table, column, rowId });
  }

  private open(
    companyId: string,
    table: string,
    column: string,
    rowId: string,
    value: Uint8Array,
  ): string {
    return decryptField(this.cfg.fieldKeys, Buffer.from(value), {
      companyId,
      table,
      column,
      rowId,
    });
  }

  /**
   * Creates (no id) or replaces the content of a draft. `asOf` is the date of the sale when it
   * is not today (a replacement for a manual invoice).
   */
  async save(
    db: TenantClient,
    actor: Actor,
    input: DraftInput,
    draftId?: string,
    asOf?: string,
  ): Promise<string> {
    const { companyId, userId } = actor;
    if (actor.branchLimit && input.branchId !== actor.branchLimit) {
      throw new AppError('PERMISSION_DENIED', 'branchId', 'You can only work in your own branch.');
    }
    const branch = await db.branch.findUnique({ where: { id: input.branchId } });
    if (!branch || branch.status !== 'active') {
      throw new AppError('NOT_FOUND', 'branchId', 'This branch is not available.');
    }
    if (input.customerId) {
      const c = await db.customer.findUnique({ where: { id: input.customerId } });
      if (!c || c.status !== 'active') {
        throw new AppError('NOT_FOUND', 'customerId', 'This customer is not available.');
      }
    }
    if (input.referencesInvoiceId) {
      const i = await db.invoice.findUnique({ where: { id: input.referencesInvoiceId } });
      if (!i || (actor.branchLimit && i.branchId !== actor.branchLimit) || i.status !== 'issued') {
        throw new AppError('NOT_FOUND', 'referencesInvoiceId', 'That invoice is not available.');
      }
    }
    const lines = await this.resolveLines(db, input);
    await this.check(db, companyId, input, lines, asOf ?? manilaDate());

    const id = draftId ?? uuidv7();
    const walkIn = !input.customerId;
    let tin: string | null = null;
    let tinBranch: string | null = null;
    if (walkIn && input.buyerTin) {
      const digits = normalizeTin(input.buyerTin);
      if (![9, 12, 14].includes(digits.length)) {
        throw new AppError('VALIDATION_FAILED', 'buyerTin', 'A TIN has 9, 12 or 14 digits.');
      }
      tin = digits.slice(0, 9);
      tinBranch = digits.length > 9 ? digits.slice(9).padStart(5, '0') : '00000';
    }
    const header = {
      branchId: input.branchId,
      customerId: input.customerId ?? null,
      buyerName: walkIn ? input.buyerName || null : null,
      buyerAddress: walkIn ? input.buyerAddress || null : null,
      buyerTinEnc: tin ? this.seal(companyId, 'invoice_drafts', 'buyer_tin', id, tin) : null,
      buyerBranchCode: tinBranch,
      referencesInvoiceId: input.referencesInvoiceId ?? null,
      notes: input.notes || null,
      updatedBy: userId,
    };

    await withTxRetry(() =>
      db.$transaction(async (tx) => {
        if (draftId) {
          await lockDraft(tx, actor, id);
          await tx.invoiceDraft.update({ where: { id }, data: header });
          await tx.invoiceDraftItem.deleteMany({ where: { draftId: id } });
          await tx.invoiceDraftClaim.deleteMany({ where: { draftId: id } });
        } else {
          await tx.invoiceDraft.create({
            data: { id, companyId, ...header, createdBy: userId },
          });
        }
        await tx.invoiceDraftItem.createMany({
          data: lines.map((l, i) => ({
            id: uuidv7(),
            companyId,
            draftId: id,
            lineNo: i + 1,
            productId: l.productId,
            description: l.description,
            unit: l.unit,
            qty: l.qty,
            unitPrice: l.unitPrice,
            priceIncludesVat: l.priceIncludesVat,
            taxType: l.taxType,
            lineDiscount: l.lineDiscount ?? '0',
          })),
        });
        if (input.claims.length > 0) {
          await tx.invoiceDraftClaim.createMany({
            data: input.claims.map((c, i) => {
              const claimId = uuidv7();
              const sealed = (column: string, value: string) =>
                this.seal(companyId, 'invoice_draft_claims', column, claimId, value);
              return {
                id: claimId,
                companyId,
                draftId: id,
                claimNo: i + 1,
                category: c.category,
                idType: c.idType,
                idNumberEnc: sealed('id_number', c.idNumber),
                holderNameEnc: sealed('holder_name', c.holderName),
                childNameEnc: c.childName ? sealed('child_name', c.childName) : null,
                diners: c.diners ?? null,
                lineNos: c.lineNos,
              };
            }),
          });
        }
        await this.audit.record(tx, {
          companyId,
          module: 'invoices',
          action: draftId ? 'draft.update' : 'draft.create',
          entityType: 'invoice_draft',
          entityId: id,
          after: { branchId: input.branchId, lines: lines.length, claims: input.claims.length },
        });
      }),
    );
    return id;
  }

  /** The draft with buyer and claim details decrypted, for the editing screen. */
  async get(db: TenantClient, actor: Actor, id: string) {
    const d = await db.invoiceDraft.findUnique({
      where: { id },
      include: {
        items: { orderBy: { lineNo: 'asc' } },
        claims: { orderBy: { claimNo: 'asc' } },
        customer: { select: { name: true } },
      },
    });
    if (!d || (actor.branchLimit && d.branchId !== actor.branchLimit)) {
      throw new AppError('NOT_FOUND');
    }
    const { companyId } = actor;
    const referenced = d.referencesInvoiceId
      ? await db.invoice.findUnique({
          where: { id: d.referencesInvoiceId },
          select: { serialNo: true },
        })
      : null;
    const claim = (column: string, rowId: string, v: Uint8Array) =>
      this.open(companyId, 'invoice_draft_claims', column, rowId, v);
    return {
      id: d.id,
      status: d.status,
      invoiceId: d.invoiceId,
      branchId: d.branchId,
      customerId: d.customerId,
      customerName: d.customer?.name ?? null,
      buyerName: d.buyerName,
      buyerAddress: d.buyerAddress,
      buyerTin: d.buyerTinEnc
        ? `${this.open(companyId, 'invoice_drafts', 'buyer_tin', d.id, d.buyerTinEnc)}-${d.buyerBranchCode ?? '00000'}`
        : null,
      referencesInvoiceId: d.referencesInvoiceId,
      referencesSerialNo: referenced?.serialNo ?? null,
      notes: d.notes,
      updatedAt: d.updatedAt,
      lines: d.items.map((l) => ({
        productId: l.productId,
        description: l.description,
        unit: l.unit,
        qty: dec(l.qty),
        unitPrice: dec(l.unitPrice),
        priceIncludesVat: l.priceIncludesVat,
        taxType: l.taxType,
        lineDiscount: dec(l.lineDiscount),
      })),
      claims: d.claims.map((c) => ({
        category: c.category,
        idType: c.idType,
        idNumber: claim('id_number', c.id, c.idNumberEnc),
        holderName: claim('holder_name', c.id, c.holderNameEnc),
        childName: c.childNameEnc ? claim('child_name', c.id, c.childNameEnc) : null,
        diners: c.diners,
        lineNos: c.lineNos as number[],
      })),
    };
  }

  async discard(db: TenantClient, actor: Actor, id: string): Promise<void> {
    await db.$transaction(async (tx) => {
      await lockDraft(tx, actor, id);
      await tx.invoiceDraft.update({
        where: { id },
        data: { status: 'discarded', updatedBy: actor.userId },
      });
      await this.audit.record(tx, {
        companyId: actor.companyId,
        module: 'invoices',
        action: 'draft.discard',
        entityType: 'invoice_draft',
        entityId: id,
      });
    });
  }

  private async resolveLines(db: TenantClient, input: DraftInput) {
    const ids = input.lines.flatMap((l) => ('productId' in l ? [l.productId] : []));
    const products = new Map(
      (await db.product.findMany({ where: { id: { in: ids } } })).map((p) => [p.id, p]),
    );
    return input.lines.map((l, i) => {
      if (!('productId' in l)) {
        return { ...l, productId: null, flags: [] as ProductFlag[] };
      }
      const p = products.get(l.productId);
      if (!p || p.status !== 'active') {
        throw new AppError(
          'NOT_FOUND',
          `lines.${i}`,
          `The product on line ${i + 1} is not available.`,
        );
      }
      return {
        productId: p.id,
        description: p.description,
        unit: p.unit,
        qty: l.qty,
        unitPrice: l.unitPrice ?? p.unitPrice.toString(),
        priceIncludesVat: p.priceIncludesVat,
        taxType: p.taxType,
        lineDiscount: l.lineDiscount,
        flags: p.discountFlags as ProductFlag[],
      };
    });
  }

  /** A dry run of the engine, so a draft that could never be issued is refused now. */
  private async check(
    db: TenantClient,
    companyId: string,
    input: DraftInput,
    lines: TaxLine[],
    date: string,
  ): Promise<void> {
    const company = await db.company.findUniqueOrThrow({ where: { id: companyId } });
    const tax = await loadTaxContext(db, date);
    try {
      compute({
        vatRegistered: company.vatRegistered,
        vatRate: tax.vatRate,
        rules: tax.rules,
        lines,
        claims: input.claims.map((c) => ({
          category: c.category,
          lineNos: c.lineNos,
          diners: c.diners ?? undefined,
        })),
      });
    } catch (e) {
      if (e instanceof TaxInputError) throw new AppError('VALIDATION_FAILED', 'lines', e.message);
      throw e;
    }
  }
}

/** Locks the draft row so it cannot be edited and issued at the same moment. */
export async function lockDraft(
  tx: Pick<TenantClient, '$queryRaw'>,
  actor: Actor,
  id: string,
): Promise<void> {
  type Row = { status: string; branch_id: string };
  const rows = await tx.$queryRaw<Row[]>`
    SELECT status, branch_id FROM invoice_drafts
    WHERE id = ${id} AND company_id = ${actor.companyId} FOR UPDATE`;
  const d = rows[0];
  if (!d || (actor.branchLimit && d.branch_id !== actor.branchLimit)) {
    throw new AppError('NOT_FOUND');
  }
  if (d.status !== 'draft') {
    throw new AppError('CONFLICT', undefined, 'This draft was already issued or discarded.');
  }
}
