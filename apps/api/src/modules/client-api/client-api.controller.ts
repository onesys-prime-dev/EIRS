/**
 * The client API, /v1 (module 17). Signed in by API key only; the key fixes the company and the
 * branch, so no request names either.
 */
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Res,
  StreamableFile,
} from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import type { PrismaClient, TenantClient } from '@eirs/db';
import { AppError } from '@eirs/shared';
import { apiClient } from '../../common/context.js';
import { ApiKey, Public } from '../../common/decorators.js';
import { LicenseService } from '../../common/license.service.js';
import { TenantDb } from '../../common/tenant-db.js';
import { ZodPipe } from '../../common/zod.pipe.js';
import { CONFIG, PRISMA, type AppConfig } from '../../config.js';
import { DocumentsService } from '../invoices/documents.service.js';
import type { Actor } from '../invoices/drafts.service.js';
import { CancelBody, IdParam } from '../invoices/invoice.schema.js';
import { InvoiceService } from '../invoices/invoice.service.js';
import { openApi } from './openapi.js';
import { PosSalesService } from './pos-sales.service.js';
import { ApiMemoBody, PosReference, SaleBody, type ApiMemo, type Sale } from './schema.js';

const FindQuery = z.object({ posReference: PosReference }).strict();
const ProductQuery = z.object({ code: z.string().trim().min(1).max(50) }).strict();

/** The key as the invoice services see it: limited to its branch. */
function keyActor(): Actor & { branchLimit: string } {
  const k = apiClient();
  return { companyId: k.companyId, userId: k.id, branchLimit: k.branchId };
}

/** An invoice as the sender may see it. No buyer TIN and no claim details. */
async function invoiceView(db: TenantClient, where: { id: string } | { posReference: string }) {
  const i = await db.invoice.findFirst({
    where: { ...where, branchId: apiClient().branchId },
    include: { branch: { select: { branchCode: true } } },
  });
  if (!i) throw new AppError('NOT_FOUND');
  const [eisDocuments, memos] = await Promise.all([
    db.eisDocument.findMany({
      where: { documentType: 'invoice', documentId: i.id },
      orderBy: { transClass: 'asc' },
    }),
    db.memo.findMany({ where: { invoiceId: i.id }, orderBy: { serialNumber: 'asc' } }),
  ]);
  return {
    id: i.id,
    status: i.status,
    serialNo: i.serialNo,
    branchCode: i.branch.branchCode,
    posReference: i.posReference,
    saleAt: i.saleAt,
    issuedAt: i.issuedAt,
    buyerName: i.buyerName,
    totals: {
      totalAmountDue: i.totalAmountDue.toFixed(2),
      vatableSales: i.vatableSales.toFixed(2),
      vatAmount: i.vatAmount.toFixed(2),
      vatExemptSales: i.vatExemptSales.toFixed(2),
      zeroRatedSales: i.zeroRatedSales.toFixed(2),
      regularDiscount: i.regularDiscount.toFixed(2),
      specialDiscount: i.specialDiscount.toFixed(2),
    },
    eisDocuments: eisDocuments.map((e) => ({
      transClass: e.transClass,
      eisUniqueId: e.eisUniqueId,
      status: e.status,
      birReference: e.birReference,
    })),
    memos: memos.map((m) => ({
      id: m.id,
      serialNo: m.serialNo,
      total: m.totalAmount.toFixed(2),
      status: m.status,
    })),
  };
}

@Controller('v1')
export class ClientApiController {
  constructor(
    @Inject(TenantDb) private readonly tdb: TenantDb,
    @Inject(PRISMA) private readonly base: PrismaClient,
    @Inject(CONFIG) private readonly cfg: AppConfig,
    @Inject(PosSalesService) private readonly sales: PosSalesService,
    @Inject(InvoiceService) private readonly invoices: InvoiceService,
    @Inject(DocumentsService) private readonly documents: DocumentsService,
    @Inject(LicenseService) private readonly licenses: LicenseService,
  ) {}

  /** 201 for a new invoice; 200 when this reference was already issued with the same content. */
  @Post('invoices')
  @ApiKey('invoice.issue')
  async issue(@Body(new ZodPipe(SaleBody)) body: Sale, @Res({ passthrough: true }) res: Response) {
    const db = this.tdb.get();
    const k = apiClient();
    const { id, repeated } = await this.sales.issue(db, keyActor(), body, {
      source: 'api',
      apiClientId: k.id,
    });
    res.status(repeated ? 200 : 201);
    return invoiceView(db, { id });
  }

  @Get('invoices')
  @ApiKey('invoice.read')
  find(@Query(new ZodPipe(FindQuery)) q: z.infer<typeof FindQuery>) {
    return invoiceView(this.tdb.get(), { posReference: q.posReference });
  }

  @Get('invoices/:id')
  @ApiKey('invoice.read')
  one(@Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>) {
    return invoiceView(this.tdb.get(), { id: p.id });
  }

  @Get('invoices/:id/pdf')
  @ApiKey('invoice.pdf')
  async pdf(@Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>) {
    const db = this.tdb.get();
    const actor = keyActor();
    const doc = await this.documents.load(db, actor, p.id);
    const bytes = await this.documents.download(db, actor, this.documents.invoiceFile(actor, doc));
    return new StreamableFile(bytes, {
      type: 'application/pdf',
      disposition: `attachment; filename="${doc.header.serialNo.replace(/[^\w-]/g, '_')}.pdf"`,
    });
  }

  @Post('invoices/:id/cancel')
  @ApiKey('invoice.cancel')
  @HttpCode(200)
  async cancel(
    @Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>,
    @Body(new ZodPipe(CancelBody)) body: z.infer<typeof CancelBody>,
  ) {
    const db = this.tdb.get();
    await this.invoices.cancel(db, keyActor(), p.id, body.reason);
    return invoiceView(db, { id: p.id });
  }

  @Post('invoices/:id/memos')
  @ApiKey('memo.issue')
  async memo(
    @Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>,
    @Body(new ZodPipe(ApiMemoBody)) body: ApiMemo,
    @Res({ passthrough: true }) res: Response,
  ) {
    const db = this.tdb.get();
    const { id, repeated } = await this.sales.creditMemo(db, keyActor(), p.id, body);
    res.status(repeated ? 200 : 201);
    const m = await db.memo.findUniqueOrThrow({ where: { id } });
    return {
      id: m.id,
      serialNo: m.serialNo,
      invoiceId: m.invoiceId,
      posReference: m.posReference,
      total: m.totalAmount.toFixed(2),
      status: m.status,
    };
  }

  @Get('products')
  @ApiKey('product.read')
  async product(@Query(new ZodPipe(ProductQuery)) q: z.infer<typeof ProductQuery>) {
    const p = await this.tdb.get().product.findFirst({
      where: { code: q.code, status: 'active' },
    });
    if (!p) throw new AppError('NOT_FOUND', 'code');
    return {
      code: p.code,
      description: p.description,
      unit: p.unit,
      unitPrice: p.unitPrice.toFixed(2),
      priceIncludesVat: p.priceIncludesVat,
      taxType: p.taxType,
    };
  }

  /** Lets a POS check its key, the system and what is waiting for BIR. */
  @Get('status')
  @ApiKey(null)
  async status() {
    const k = apiClient();
    const company = await this.base.company.findUniqueOrThrow({ where: { id: k.companyId } });
    const waiting = await this.tdb.get().eisDocument.count({ where: { status: 'pending' } });
    return {
      name: this.cfg.softwareName,
      version: this.cfg.softwareVersion,
      environment: k.environment,
      companyAccess: await this.licenses.accessMode(company.accessMode),
      bir: { sending: 'not_available', waiting },
      keyExpiresAt: k.expiresAt,
      actions: [...k.actions],
    };
  }

  @Get('openapi.json')
  @Public()
  spec() {
    return openApi(this.cfg.softwareVersion);
  }
}
