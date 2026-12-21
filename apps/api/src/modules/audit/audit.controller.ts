import { Controller, Get, HttpCode, Inject, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { raiseChainAlert, verifyChain, type PrismaClient } from '@eirs/db';
import { PRISMA } from '../../config.js';
import { AuditService } from '../../common/audit.service.js';
import { companyId } from '../../common/context.js';
import { between } from '../../common/dates.js';
import { RequirePermission } from '../../common/decorators.js';
import { TenantDb } from '../../common/tenant-db.js';
import { ZodPipe } from '../../common/zod.pipe.js';

const ListQuery = z
  .object({
    cursor: z
      .string()
      .regex(/^\d{1,19}$/)
      .optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    /** The kind of record. `entityType` is the older name for the same filter. */
    entity: z.string().max(50).optional(),
    entityType: z.string().max(50).optional(),
    entityId: z.uuid().optional(),
    action: z.string().max(100).optional(),
    /** Manila calendar dates, both included. */
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    /** A user id, or part of the name or email the entry was written under. */
    actor: z.string().trim().min(1).max(255).optional(),
  })
  .strict();

@Controller('api/audit')
export class AuditController {
  constructor(
    @Inject(TenantDb) private readonly tdb: TenantDb,
    @Inject(PRISMA) private readonly base: PrismaClient,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  /** Newest first; `cursor` is the last `seq` of the previous page. */
  @Get()
  @RequirePermission('audit.view')
  async list(@Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>) {
    const when = between(q.from, q.to);
    const entity = q.entity ?? q.entityType;
    const rows = await this.tdb.get().auditLog.findMany({
      where: {
        ...(when ? { occurredAt: when } : {}),
        ...(q.actor ? { OR: [{ actorId: q.actor }, { actorName: { contains: q.actor } }] } : {}),
        ...(q.cursor ? { seq: { lt: BigInt(q.cursor) } } : {}),
        ...(entity ? { entityType: entity } : {}),
        ...(q.entityId ? { entityId: q.entityId } : {}),
        ...(q.action ? { action: q.action } : {}),
      },
      orderBy: { seq: 'desc' },
      take: q.limit,
    });
    const items = rows.map((r) => ({
      seq: r.seq.toString(),
      occurredAt: r.occurredAt,
      actorType: r.actorType,
      actorName: r.actorName,
      roleCode: r.roleCode,
      supportGrantId: r.supportGrantId,
      ip: r.ip,
      module: r.module,
      action: r.action,
      entityType: r.entityType,
      entityId: r.entityId,
      before: r.beforeJson,
      after: r.afterJson,
      rowHash: Buffer.from(r.rowHash).toString('hex'),
    }));
    return { items, nextCursor: items.length === q.limit ? items[items.length - 1]!.seq : null };
  }

  /** Recomputes the company's hash chain (SEC-AL-2); the check itself is audited. */
  @Post('verify')
  @RequirePermission('audit.verify')
  @HttpCode(200)
  async verify() {
    const result = await verifyChain(this.base, companyId());
    await this.base.$transaction((tx) =>
      this.audit.record(tx, {
        companyId: companyId(),
        module: 'audit',
        action: 'audit.verify',
        after: { ...result },
      }),
    );
    if (!result.ok) await raiseChainAlert(this.base, companyId(), result.brokenAt, new Date());
    return result;
  }
}
