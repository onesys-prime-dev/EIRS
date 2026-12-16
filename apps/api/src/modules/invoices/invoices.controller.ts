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
import { RequirePermission } from '../../common/decorators.js';
import type { Mailer } from '../../common/mailer.js';
import { TenantDb } from '../../common/tenant-db.js';
import { ZodPipe } from '../../common/zod.pipe.js';
import { MAILER } from '../../config.js';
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

const manilaStart = (date: string) => new Date(`${date}T00:00:00+08:00`);
const masked = (v: string) => (v.length <= 4 ? '••••' : `••••${v.slice(-4)}`);

@Controller('api/invoices')
export class InvoicesController {
  constructor(
    @Inject(TenantDb) private readonly tdb: TenantDb,
    @Inject(InvoiceService) private readonly invoices: InvoiceService,
    @Inject(DocumentsService) private readonly documents: DocumentsService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(MAILER) private readonly mailer: Mailer,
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
        ...(q.from || q.to
          ? {
              issuedAt: {
                ...(q.from ? { gte: manilaStart(q.from) } : {}),
                ...(q.to ? { lt: new Date(manilaStart(q.to).getTime() + 86_400_000) } : {}),
              },
            }
          : {}),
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
    } = await this.documents.load(db, actor, p.id);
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
    // Stored before the download is recorded: a failed render must not use up the original.
    // It is stored even when this request prints a marked copy.
    const original = await this.documents.original(db, actor, doc);
    const reprint = await db.$transaction(async (tx) => {
      // Locked so two first downloads cannot both be the original.
      await tx.$queryRaw`SELECT id FROM invoices
        WHERE id = ${p.id} AND company_id = ${actor.companyId} FOR UPDATE`;
      const earlier = await tx.auditLog.count({
        where: { entityId: p.id, action: 'invoice.pdf' },
      });
      await this.audit.record(tx, {
        companyId: companyId(),
        module: 'invoices',
        action: 'invoice.pdf',
        entityType: 'invoice',
        entityId: p.id,
        after: { copy: earlier > 0 ? 'reprint' : 'original' },
      });
      return earlier > 0;
    });
    const cancelled = doc.header.status === 'cancelled';
    const bytes =
      reprint || cancelled
        ? await this.documents.render(actor, doc, { reprint, cancelled })
        : original;
    return new StreamableFile(bytes, {
      type: 'application/pdf',
      disposition: `attachment; filename="${doc.header.serialNo}.pdf"`,
    });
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
    const pdf = await this.documents.original(db, actor, doc);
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
