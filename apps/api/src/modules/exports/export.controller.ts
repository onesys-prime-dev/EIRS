/** Full data export for the company (module 18): ask, watch, download. */
import { Controller, Get, HttpCode, Inject, Param, Post, StreamableFile } from '@nestjs/common';
import type { ExportJob, PrismaClient } from '@eirs/db';
import { AppError, uuidv7 } from '@eirs/shared';
import { AuditService } from '../../common/audit.service.js';
import { auth, companyId } from '../../common/context.js';
import { RequirePermission } from '../../common/decorators.js';
import { TenantDb } from '../../common/tenant-db.js';
import { ZodPipe } from '../../common/zod.pipe.js';
import { PRISMA } from '../../config.js';
import { IdParam } from '../invoices/invoice.schema.js';
import { ExportService } from './export.service.js';
import type { z } from 'zod';

const view = (j: ExportJob) => ({
  id: j.id,
  status: j.status,
  createdAt: j.createdAt,
  finishedAt: j.finishedAt,
  expiresAt: j.expiresAt,
  downloadedAt: j.downloadedAt,
  size: j.zipSize?.toString() ?? null,
  sha256: j.zipSha256 ? Buffer.from(j.zipSha256).toString('hex') : null,
  note: j.error,
});

@Controller('api/exports')
export class ExportController {
  constructor(
    @Inject(TenantDb) private readonly tdb: TenantDb,
    @Inject(PRISMA) private readonly base: PrismaClient,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ExportService) private readonly exports: ExportService,
  ) {}

  @Get()
  @RequirePermission('export.full')
  async list() {
    const rows = await this.tdb.get().exportJob.findMany({
      orderBy: { createdAt: 'desc' },
      take: 20,
    });
    return rows.map(view);
  }

  @Post()
  @RequirePermission('export.full')
  @HttpCode(202)
  async create() {
    const co = companyId();
    const me = auth().user;
    const busy = await this.tdb.get().exportJob.count({
      where: { status: { in: ['queued', 'building'] } },
    });
    if (busy > 0) throw new AppError('CONFLICT', undefined, 'An export is already being made.');
    const id = uuidv7();
    await this.base.$transaction(async (tx) => {
      await tx.exportJob.create({ data: { id, companyId: co, requestedBy: me.id } });
      await this.audit.record(tx, {
        companyId: co,
        module: 'exports',
        action: 'export.requested',
        entityType: 'export',
        entityId: id,
      });
    });
    await this.exports.announce(co, me.name);
    this.exports.kick();
    return { id };
  }

  @Get(':id/file')
  @RequirePermission('export.full')
  async file(@Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>) {
    const co = companyId();
    const job = await this.tdb.get().exportJob.findUnique({ where: { id: p.id } });
    if (!job || job.status !== 'ready' || !job.expiresAt || job.expiresAt <= new Date()) {
      throw new AppError('NOT_FOUND');
    }
    const stream = await this.exports.open(job);
    await this.base.$transaction(async (tx) => {
      await tx.exportJob.update({ where: { id: job.id }, data: { downloadedAt: new Date() } });
      await this.audit.record(tx, {
        companyId: co,
        module: 'exports',
        action: 'export.downloaded',
        entityType: 'export',
        entityId: job.id,
      });
    });
    return new StreamableFile(stream, {
      type: 'application/zip',
      disposition: `attachment; filename="eirs-export-${job.createdAt.toISOString().slice(0, 10)}.zip"`,
      ...(job.zipSize !== null && { length: Number(job.zipSize) }),
    });
  }
}
