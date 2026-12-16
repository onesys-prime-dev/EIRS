/**
 * Reports on screen, as PDF and as Excel. Every time one is produced it is audited, with the
 * fingerprint of the file that left the system.
 */
import { Controller, Get, Inject, Param, Query, StreamableFile } from '@nestjs/common';
import { z } from 'zod';
import { sha256 } from '@eirs/crypto';
import type { PrismaClient } from '@eirs/db';
import { renderReportPdf, renderReportXlsx, type ReportData } from '@eirs/documents';
import { AppError } from '@eirs/shared';
import { AuditService } from '../../common/audit.service.js';
import { auth, companyId } from '../../common/context.js';
import { manilaEnd, manilaStart } from '../../common/dates.js';
import { RequirePermission } from '../../common/decorators.js';
import { TenantDb } from '../../common/tenant-db.js';
import { ZodPipe } from '../../common/zod.pipe.js';
import { CONFIG, PRISMA, type AppConfig } from '../../config.js';
import { buildReport } from './build.js';
import { REPORTS, type ReportDef, type ReportParams } from './definitions.js';

/** Most rows in each form. A longer report needs a shorter period. */
export const MAX_ROWS = { screen: 100_000, xlsx: 100_000, pdf: 5_000 };
/** The screen lists this many; the totals still cover every row. */
const SCREEN_ROWS = 500;
const MAX_DAYS = 366;

const Name = z.object({ report: z.string().max(40) }).strict();
const Filters = z.object({
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  branchId: z.uuid().optional(),
  period: z.enum(['day', 'month']).default('day'),
});
const ViewQuery = Filters.strict();
const FileQuery = Filters.extend({ format: z.enum(['pdf', 'xlsx']) }).strict();

const TYPES = {
  pdf: 'application/pdf',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

/** The route's permission lets the user in; the report itself may ask for more. */
function find(id: string): ReportDef {
  const def = Object.hasOwn(REPORTS, id) ? REPORTS[id] : undefined;
  if (!def) throw new AppError('NOT_FOUND');
  if (!auth().permissions.has(def.permission)) throw new AppError('PERMISSION_DENIED');
  return def;
}

function parameters(def: ReportDef, q: z.infer<typeof Filters>): ReportParams {
  const { from = '', to = '' } = q;
  if (def.dated && (!from || !to)) {
    throw new AppError('VALIDATION_FAILED', from ? 'to' : 'from', 'Choose the period.');
  }
  const start = def.dated ? manilaStart(from) : new Date(0);
  const end = def.dated ? manilaEnd(to) : new Date(0);
  if (def.dated) {
    const days = (end.getTime() - start.getTime()) / 86_400_000;
    if (days < 1)
      throw new AppError('VALIDATION_FAILED', 'to', 'The end date is before the start.');
    const max = def.byPeriod && q.period === 'month' ? MAX_DAYS * 5 : MAX_DAYS;
    if (days > max) throw new AppError('VALIDATION_FAILED', 'to', `Choose at most ${max} days.`);
  }
  return {
    from,
    to,
    start,
    end,
    branchId: (def.byBranch ? q.branchId : undefined) ?? null,
    period: q.period,
  };
}

@Controller('api/reports')
export class ReportsController {
  constructor(
    @Inject(TenantDb) private readonly tdb: TenantDb,
    @Inject(PRISMA) private readonly base: PrismaClient,
    @Inject(CONFIG) private readonly cfg: AppConfig,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  /** The reports this user may run. */
  @Get()
  @RequirePermission('report.view')
  list() {
    return Object.entries(REPORTS)
      .filter(([, d]) => auth().permissions.has(d.permission))
      .map(([id, d]) => ({
        id,
        title: d.title,
        dated: d.dated,
        byBranch: d.byBranch,
        byPeriod: d.byPeriod ?? false,
      }));
  }

  private build(def: ReportDef, p: ReportParams, limit: number): Promise<ReportData> {
    return buildReport(
      {
        db: this.tdb.get(),
        base: this.base,
        companyId: companyId(),
        keys: this.cfg.fieldKeys,
        generatedBy: auth().user.name,
        software: {
          name: this.cfg.softwareName,
          version: this.cfg.softwareVersion,
          release: this.cfg.release,
        },
      },
      def,
      p,
      limit,
    );
  }

  private async record(action: 'report.view' | 'report.export', after: object): Promise<void> {
    await this.base.$transaction((tx) =>
      this.audit.record(tx, {
        companyId: companyId(),
        module: 'reports',
        action,
        entityType: 'report',
        after: { ...after },
      }),
    );
  }

  @Get(':report')
  @RequirePermission('report.view')
  async show(
    @Param(new ZodPipe(Name)) { report }: z.infer<typeof Name>,
    @Query(new ZodPipe(ViewQuery)) q: z.infer<typeof ViewQuery>,
  ) {
    const def = find(report);
    const p = parameters(def, q);
    const data = await this.build(def, p, MAX_ROWS.screen);
    await this.record('report.view', {
      report,
      period: data.period,
      branchId: p.branchId,
      rows: data.rows.length,
    });
    return { ...data, rows: data.rows.slice(0, SCREEN_ROWS), rowCount: data.rows.length };
  }

  @Get(':report/file')
  @RequirePermission('report.export')
  async file(
    @Param(new ZodPipe(Name)) { report }: z.infer<typeof Name>,
    @Query(new ZodPipe(FileQuery)) q: z.infer<typeof FileQuery>,
  ) {
    const def = find(report);
    const p = parameters(def, q);
    const data = await this.build(def, p, MAX_ROWS[q.format]);
    const bytes = q.format === 'pdf' ? (await renderReportPdf(data)).pdf : renderReportXlsx(data);
    await this.record('report.export', {
      report,
      period: data.period,
      branchId: p.branchId,
      rows: data.rows.length,
      format: q.format,
      sha256: sha256(bytes).toString('hex'),
    });
    const when = def.dated ? `${p.from}-to-${p.to}` : data.generatedAt.slice(0, 10);
    return new StreamableFile(bytes, {
      type: TYPES[q.format],
      disposition: `attachment; filename="eirs-${report}-${when}.${q.format}"`,
    });
  }
}
