/**
 * Replacement e-invoices for manual invoices issued while the system was down (RMC 98-2026).
 * Entered and issued in one step, under their own permission, with a list to reconcile against
 * the manual booklet.
 */
import { Body, Controller, Get, HttpCode, Inject, Post } from '@nestjs/common';
import type { z } from 'zod';
import { RequirePermission } from '../../common/decorators.js';
import { TenantDb } from '../../common/tenant-db.js';
import { ZodPipe } from '../../common/zod.pipe.js';
import { PreviewBody, previewTax } from '../tax/preview.js';
import { branchOptions, currentActor } from './drafts.controller.js';
import { DraftsService } from './drafts.service.js';
import { ReplacementBody } from './invoice.schema.js';
import { InvoiceService } from './invoice.service.js';

@Controller('api/replacements')
export class ReplacementsController {
  constructor(
    @Inject(TenantDb) private readonly tdb: TenantDb,
    @Inject(DraftsService) private readonly drafts: DraftsService,
    @Inject(InvoiceService) private readonly invoices: InvoiceService,
  ) {}

  /** The most recent 200, by manual invoice date. */
  @Get()
  @RequirePermission('invoice.replace_manual')
  async list() {
    const rows = await this.tdb.get().invoice.findMany({
      where: { source: 'replacement' },
      orderBy: [{ replacesManualInvoiceDate: 'desc' }, { issuedAt: 'desc' }],
      take: 200,
      include: { branch: { select: { branchCode: true } } },
    });
    return rows.map((r) => ({
      id: r.id,
      branchCode: r.branch.branchCode,
      manualInvoiceNo: r.replacesManualInvoiceNo,
      manualInvoiceDate: r.replacesManualInvoiceDate!.toISOString().slice(0, 10),
      serialNo: r.serialNo,
      issuedAt: r.issuedAt,
      total: r.totalAmountDue.toFixed(2),
      status: r.status,
    }));
  }

  @Get('options')
  @RequirePermission('invoice.replace_manual')
  options() {
    return branchOptions(this.tdb.get(), currentActor().branchLimit);
  }

  @Post('preview')
  @RequirePermission('invoice.replace_manual')
  @HttpCode(200)
  preview(@Body(new ZodPipe(PreviewBody)) body: z.infer<typeof PreviewBody>) {
    return previewTax(this.tdb.get(), body);
  }

  @Post()
  @RequirePermission('invoice.replace_manual')
  async create(@Body(new ZodPipe(ReplacementBody)) body: z.infer<typeof ReplacementBody>) {
    const db = this.tdb.get();
    const actor = currentActor();
    const { manualInvoiceNo, manualInvoiceDate, expectedTotalDue, ...draft } = body;
    const draftId = await this.drafts.save(db, actor, draft, undefined, manualInvoiceDate);
    try {
      const invoiceId = await this.invoices.issue(db, actor, draftId, {
        expectedTotalDue,
        replaces: { number: manualInvoiceNo, date: manualInvoiceDate },
      });
      return { invoiceId };
    } catch (e) {
      // Nothing was issued: do not leave a draft behind that would issue without the manual number.
      await this.drafts.discard(db, actor, draftId);
      throw e;
    }
  }
}
