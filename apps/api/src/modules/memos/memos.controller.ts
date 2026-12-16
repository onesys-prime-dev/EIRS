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
import { between } from '../../common/dates.js';
import { RequirePermission } from '../../common/decorators.js';
import { TenantDb } from '../../common/tenant-db.js';
import { ZodPipe } from '../../common/zod.pipe.js';
import { DocumentsService } from '../invoices/documents.service.js';
import { currentActor } from '../invoices/drafts.controller.js';
import { CancelBody, IdParam } from '../invoices/invoice.schema.js';
import { MEMO_REASONS } from './memo.schema.js';
import { MemoService } from './memo.service.js';

const ListQuery = z
  .object({
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    cursor: z.uuid().optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();

const money = (v: { toFixed(places: number): string }) => v.toFixed(2);

@Controller('api/memos')
export class MemosController {
  constructor(
    @Inject(TenantDb) private readonly tdb: TenantDb,
    @Inject(MemoService) private readonly memos: MemoService,
    @Inject(DocumentsService) private readonly documents: DocumentsService,
  ) {}

  @Get()
  @RequirePermission('invoice.view')
  async list(@Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>) {
    const { branchLimit } = currentActor();
    const issuedAt = between(q.from, q.to);
    const rows = await this.tdb.get().memo.findMany({
      where: {
        ...(branchLimit ? { branchId: branchLimit } : {}),
        ...(issuedAt ? { issuedAt } : {}),
      },
      orderBy: [{ issuedAt: 'desc' }, { id: 'desc' }],
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      take: q.limit,
      include: { invoice: { select: { serialNo: true, buyerName: true } } },
    });
    return {
      items: rows.map((m) => ({
        id: m.id,
        serialNo: m.serialNo,
        issuedAt: m.issuedAt,
        invoiceId: m.invoiceId,
        invoiceSerialNo: m.invoice.serialNo,
        buyerName: m.invoice.buyerName,
        total: money(m.totalAmount),
        status: m.status,
      })),
      nextCursor: rows.length === q.limit ? rows[rows.length - 1]!.id : null,
    };
  }

  @Get(':id')
  @RequirePermission('invoice.view')
  async get(@Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>) {
    const db = this.tdb.get();
    const actor = currentActor();
    const { memo, items, invoice, eisDocuments, unchanged } = await this.documents.loadMemo(
      db,
      actor,
      p.id,
    );
    const cancellation = await db.cancellation.findFirst({
      where: { documentType: 'memo', documentId: memo.id },
    });
    return {
      id: memo.id,
      serialNo: memo.serialNo,
      issuedAt: memo.issuedAt,
      status: memo.status,
      unchanged,
      invoice: {
        id: memo.invoiceId,
        serialNo: invoice.header.serialNo,
        buyerName: invoice.header.buyerName,
      },
      reasonLabel: MEMO_REASONS[memo.reasonCode],
      reason: memo.reason,
      lines: items.map((l) => ({
        lineNo: l.lineNo,
        description: l.description,
        unit: l.unit,
        qty: l.qty.toString(),
        total: money(l.lineTotal),
      })),
      totals: {
        vatableSales: money(memo.vatableSales),
        vatAmount: money(memo.vatAmount),
        vatExemptSales: money(memo.vatExemptSales),
        zeroRatedSales: money(memo.zeroRatedSales),
        total: money(memo.totalAmount),
      },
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

  @Get(':id/pdf')
  @RequirePermission('document.download')
  async pdf(@Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>) {
    const db = this.tdb.get();
    const actor = currentActor();
    const doc = await this.documents.loadMemo(db, actor, p.id);
    const bytes = await this.documents.download(db, actor, this.documents.memoFile(actor, doc));
    return new StreamableFile(bytes, {
      type: 'application/pdf',
      disposition: `attachment; filename="${doc.memo.serialNo}.pdf"`,
    });
  }

  @Post(':id/cancel')
  @RequirePermission('invoice.cancel')
  @HttpCode(200)
  async cancel(
    @Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>,
    @Body(new ZodPipe(CancelBody)) body: z.infer<typeof CancelBody>,
  ) {
    await this.memos.cancel(this.tdb.get(), currentActor(), p.id, body.reason);
    return { ok: true };
  }
}
