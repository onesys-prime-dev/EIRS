import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  StreamableFile,
} from '@nestjs/common';
import { z } from 'zod';
import { AppError } from '@eirs/shared';
import { AuditService } from '../../common/audit.service.js';
import { companyId } from '../../common/context.js';
import { between } from '../../common/dates.js';
import { RequirePermission } from '../../common/decorators.js';
import type { Mailer } from '../../common/mailer.js';
import { TenantDb } from '../../common/tenant-db.js';
import { ZodPipe } from '../../common/zod.pipe.js';
import { MAILER } from '../../config.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { MemoBody, MemoPreviewBody } from '../memos/memo.schema.js';
import { MemoService } from '../memos/memo.service.js';
import { remainingByItem } from '../memos/remaining.js';
import { DocumentsService } from './documents.service.js';
import { currentActor } from './drafts.controller.js';
import { CancelBody, IdParam } from './invoice.schema.js';
import { InvoiceService } from './invoice.service.js';

const ListQuery = z
  .object({
    /** Manila dates, both included. */
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    branchId: z.uuid().optional(),
    customerId: z.uuid().optional(),
    status: z.enum(['issued', 'cancelled']).optional(),
    serial: z.string().trim().max(30).optional(),
    cursor: z.uuid().optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();

const EmailBody = z.object({ to: z.string().trim().email().max(254) }).strict();

const masked = (v: string) => (v.length <= 4 ? '••••' : `••••${v.slice(-4)}`);

@Controller('api/invoices')
export class InvoicesController {
  constructor(
    @Inject(TenantDb) private readonly tdb: TenantDb,
    @Inject(InvoiceService) private readonly invoices: InvoiceService,
    @Inject(DocumentsService) private readonly documents: DocumentsService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(MAILER) private readonly mailer: Mailer,
    @Inject(MemoService) private readonly memos: MemoService,
    @Inject(ApprovalsService) private readonly approvals: ApprovalsService,
  ) {}

  @Get()
  @RequirePermission('invoice.view')
  async list(@Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>) {
    const { branchLimit } = currentActor();
    const branchId = branchLimit ?? q.branchId;
    const rows = await this.tdb.get().invoice.findMany({
      where: {
        ...(branchId ? { branchId } : {}),
        ...(q.customerId ? { customerId: q.customerId } : {}),
        ...(q.status ? { status: q.status } : {}),
        ...(q.serial ? { serialNo: { contains: q.serial } } : {}),
        ...(q.from || q.to ? { issuedAt: between(q.from, q.to) } : {}),
      },
      orderBy: [{ issuedAt: 'desc' }, { id: 'desc' }],
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      take: q.limit,
      select: {
        id: true,
        serialNo: true,
        issuedAt: true,
        branchId: true,
        buyerName: true,
        totalAmountDue: true,
        status: true,
      },
    });
    return {
      items: rows.map((r) => ({ ...r, totalAmountDue: r.totalAmountDue.toFixed(2) })),
      nextCursor: rows.length === q.limit ? rows[rows.length - 1]!.id : null,
    };
  }

  @Get(':id')
  @RequirePermission('invoice.view')
  async get(@Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>) {
    const actor = currentActor();
    const db = this.tdb.get();
    const {
      header: h,
      items,
      claims,
      eisDocuments,
      unchanged,
      additionTo,
    } = await this.documents.load(db, actor, p.id);
    const [remaining, memos] = await Promise.all([
      remainingByItem(db, items),
      db.memo.findMany({ where: { invoiceId: h.id }, orderBy: { issuedAt: 'asc' } }),
    ]);
    const cancellation = await db.cancellation.findFirst({
      where: { documentType: 'invoice', documentId: h.id },
    });
    const money = (v: { toFixed(places: number): string }) => v.toFixed(2);
    const open = (column: string, rowId: string, v: Uint8Array) =>
      this.documents.open(actor.companyId, 'invoice_discount_claims', column, rowId, v);
    return {
      id: h.id,
      serialNo: h.serialNo,
      issuedAt: h.issuedAt,
      status: h.status,
      source: h.source,
      replaces:
        h.replacesManualInvoiceNo && h.replacesManualInvoiceDate
          ? {
              number: h.replacesManualInvoiceNo,
              date: h.replacesManualInvoiceDate.toISOString().slice(0, 10),
            }
          : null,
      additionTo: h.referencesInvoiceId
        ? { id: h.referencesInvoiceId, serialNo: additionTo }
        : null,
      /** False means the stored record no longer matches what was issued. */
      unchanged,
      branchId: h.branchId,
      seller: {
        name: h.sellerRegisteredName,
        tin: `${h.sellerTin}-${h.sellerBranchCode}`,
        address: h.sellerAddress,
        vatRegistered: h.sellerVatRegistered,
      },
      buyer: {
        customerId: h.customerId,
        name: h.buyerName,
        address: h.buyerAddress,
        tin: h.buyerTinEnc
          ? `${this.documents.open(actor.companyId, 'invoices', 'buyer_tin', h.id, h.buyerTinEnc)}-${h.buyerBranchCode ?? '00000'}`
          : null,
      },
      notes: h.notes,
      lines: items.map((l) => ({
        lineNo: l.lineNo,
        description: l.description,
        unit: l.unit,
        qty: l.qty.toString(),
        unitPrice: l.unitPrice.toString(),
        taxType: l.taxType,
        discount: money(l.lineDiscount.plus(l.specialDiscount)),
        total: money(l.lineTotal),
        // What earlier memos have left to credit.
        remainingQty: remaining.get(l.id)!.qty,
        remainingTotal: remaining.get(l.id)!.amounts.total,
      })),
      memos: memos.map((m) => ({
        id: m.id,
        serialNo: m.serialNo,
        issuedAt: m.issuedAt,
        total: money(m.totalAmount),
        status: m.status,
      })),
      totals: {
        gross: money(h.grossAmount),
        regularDiscount: money(h.regularDiscount),
        specialDiscount: money(h.specialDiscount),
        vatRemoved: money(h.vatRemoved),
        vatableSales: money(h.vatableSales),
        vatAmount: money(h.vatAmount),
        vatExemptSales: money(h.vatExemptSales),
        zeroRatedSales: money(h.zeroRatedSales),
        totalDue: money(h.totalAmountDue),
      },
      // The ID number is masked here; the printed invoice carries it in full.
      claims: claims.map((c) => ({
        category: c.category,
        holderName: open('holder_name', c.id, c.holderNameEnc),
        idType: c.idType,
        idNumber: masked(open('id_number', c.id, c.idNumberEnc)),
        discount: money(c.discountAmount),
      })),
      eisDocuments: eisDocuments.map((e) => ({
        transClass: e.transClass,
        eisUniqueId: e.eisUniqueId,
        total: money(e.totalAmount),
        status: e.status,
      })),
      cancellation: cancellation
        ? { reason: cancellation.reason, cancelledAt: cancellation.cancelledAt }
        : null,
    };
  }

  /** The first download is the original; every later one is marked REPRINT. Audited. */
  @Get(':id/pdf')
  @RequirePermission('document.download')
  async pdf(@Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>) {
    const actor = currentActor();
    const db = this.tdb.get();
    const doc = await this.documents.load(db, actor, p.id);
    const bytes = await this.documents.download(db, actor, this.documents.invoiceFile(actor, doc));
    return new StreamableFile(bytes, {
      type: 'application/pdf',
      disposition: `attachment; filename="${doc.header.serialNo}.pdf"`,
    });
  }

  @Post(':id/memos/preview')
  @RequirePermission('memo.issue')
  @HttpCode(200)
  previewMemo(
    @Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>,
    @Body(new ZodPipe(MemoPreviewBody)) body: z.infer<typeof MemoPreviewBody>,
  ) {
    return this.memos.preview(this.tdb.get(), currentActor(), p.id, body.lines);
  }

  @Post(':id/memos')
  @RequirePermission('memo.issue')
  async creditMemo(
    @Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>,
    @Body(new ZodPipe(MemoBody)) body: z.infer<typeof MemoBody>,
  ) {
    const db = this.tdb.get();
    const actor = currentActor();
    // Checked now, so a request that could never be issued is not held for someone to approve.
    if (await this.approvals.required()) await this.memos.preview(db, actor, p.id, body.lines);
    return this.approvals.guarded(
      'credit_memo',
      `Credit memo (${body.reasonCode}) on invoice ${p.id}`,
      { invoiceId: p.id, body },
      async () => ({ memoId: await this.memos.issue(db, actor, p.id, body) }),
    );
  }

  @Post(':id/email')
  @RequirePermission('document.download')
  @HttpCode(200)
  async email(
    @Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>,
    @Body(new ZodPipe(EmailBody)) body: z.infer<typeof EmailBody>,
  ) {
    const actor = currentActor();
    const db = this.tdb.get();
    const doc = await this.documents.load(db, actor, p.id);
    if (doc.header.status === 'cancelled') throw new AppError('DOCUMENT_ALREADY_CANCELLED');
    const pdf = await this.documents.original(db, actor, this.documents.invoiceFile(actor, doc));
    // Recorded before sending: a failed send is still an attempt to send the document out.
    await db.$transaction((tx) =>
      this.audit.record(tx, {
        companyId: companyId(),
        module: 'invoices',
        action: 'invoice.email',
        entityType: 'invoice',
        entityId: p.id,
        after: { to: body.to },
      }),
    );
    const sent = await this.mailer.send(
      body.to,
      `Invoice ${doc.header.serialNo} from ${doc.header.sellerRegisteredName}`,
      `Your invoice ${doc.header.serialNo} is attached.`,
      [{ filename: `${doc.header.serialNo}.pdf`, content: pdf, contentType: 'application/pdf' }],
    );
    if (!sent) throw new AppError('INTERNAL', undefined, 'The email could not be sent.');
    return { ok: true };
  }

  @Post(':id/cancel')
  @RequirePermission('invoice.cancel')
  @HttpCode(200)
  async cancel(
    @Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>,
    @Body(new ZodPipe(CancelBody)) body: z.infer<typeof CancelBody>,
  ) {
    await this.invoices.cancel(this.tdb.get(), currentActor(), p.id, body.reason);
    return { ok: true };
  }
}
