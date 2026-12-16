import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import type { z } from 'zod';
import type { TenantClient } from '@eirs/db';
import { auth, companyId } from '../../common/context.js';
import { RequirePermission } from '../../common/decorators.js';
import { TenantDb } from '../../common/tenant-db.js';
import { ZodPipe } from '../../common/zod.pipe.js';
import { DraftsService, type Actor } from './drafts.service.js';
import { DraftBody, IdParam, IssueBody, type DraftInput } from './invoice.schema.js';
import { InvoiceService } from './invoice.service.js';

/** The signed-in user as the invoice services see them. */
export function currentActor(): Actor {
  return { companyId: companyId(), userId: auth().user.id, branchLimit: auth().branchId };
}

/** The branches a user may issue from. */
export async function branchOptions(db: TenantClient, branchLimit: string | null) {
  const branches = await db.branch.findMany({
    where: { status: 'active', ...(branchLimit ? { id: branchLimit } : {}) },
    orderBy: { branchCode: 'asc' },
    select: { id: true, branchCode: true, name: true },
  });
  return { branches };
}

@Controller('api/drafts')
export class DraftsController {
  constructor(
    @Inject(TenantDb) private readonly tdb: TenantDb,
    @Inject(DraftsService) private readonly drafts: DraftsService,
    @Inject(InvoiceService) private readonly invoices: InvoiceService,
  ) {}

  @Get()
  @RequirePermission('invoice.create')
  async list() {
    const { branchLimit } = currentActor();
    const rows = await this.tdb.get().invoiceDraft.findMany({
      where: { status: 'draft', ...(branchLimit ? { branchId: branchLimit } : {}) },
      orderBy: { updatedAt: 'desc' },
      take: 100,
      include: { customer: { select: { name: true } }, _count: { select: { items: true } } },
    });
    return rows.map((d) => ({
      id: d.id,
      branchId: d.branchId,
      buyer: d.customer?.name ?? d.buyerName,
      lines: d._count.items,
      updatedAt: d.updatedAt,
    }));
  }

  /** What the editor needs that a cashier cannot read elsewhere. Declared before :id. */
  @Get('options')
  @RequirePermission('invoice.create')
  options() {
    return branchOptions(this.tdb.get(), currentActor().branchLimit);
  }

  @Get(':id')
  @RequirePermission('invoice.create')
  get(@Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>) {
    return this.drafts.get(this.tdb.get(), currentActor(), p.id);
  }

  @Post()
  @RequirePermission('invoice.create')
  async create(@Body(new ZodPipe(DraftBody)) body: DraftInput) {
    const db = this.tdb.get();
    const actor = currentActor();
    const id = await this.drafts.save(db, actor, body);
    return this.drafts.get(db, actor, id);
  }

  @Patch(':id')
  @RequirePermission('invoice.create')
  async update(
    @Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>,
    @Body(new ZodPipe(DraftBody)) body: DraftInput,
  ) {
    const db = this.tdb.get();
    const actor = currentActor();
    await this.drafts.save(db, actor, body, p.id);
    return this.drafts.get(db, actor, p.id);
  }

  @Delete(':id')
  @RequirePermission('invoice.create')
  @HttpCode(200)
  async discard(@Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>) {
    await this.drafts.discard(this.tdb.get(), currentActor(), p.id);
    return { ok: true };
  }

  @Post(':id/issue')
  @RequirePermission('invoice.issue')
  async issue(
    @Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>,
    @Body(new ZodPipe(IssueBody)) body: z.infer<typeof IssueBody>,
  ) {
    const invoiceId = await this.invoices.issue(this.tdb.get(), currentActor(), p.id, body);
    return { invoiceId };
  }
}
