/**
 * Sales files from a POS that cannot call the API (module 17). The file itself is not kept: its
 * rows are stored encrypted until they are processed, then cleared.
 */
import { Body, Controller, Get, Inject, Param, Post, Query, StreamableFile } from '@nestjs/common';
import { z } from 'zod';
import { encryptField, sha256 } from '@eirs/crypto';
import { readSheet, renderReportXlsx, SheetError, tin, type ReportData } from '@eirs/documents';
import { AppError, uuidv7 } from '@eirs/shared';
import { AuditService } from '../../common/audit.service.js';
import { auth, companyId } from '../../common/context.js';
import { RequirePermission } from '../../common/decorators.js';
import { TenantDb } from '../../common/tenant-db.js';
import { ZodPipe } from '../../common/zod.pipe.js';
import { CONFIG, type AppConfig } from '../../config.js';
import { branchOptions } from '../invoices/drafts.controller.js';
import { IdParam } from '../invoices/invoice.schema.js';
import { manilaStamp } from '../reports/definitions.js';
import { ImportRunner } from './import-runner.service.js';
import { buildSale, readRows, type FileRow } from './sales-file.js';

/** Data rows, not counting the heading (SEC-IN-2; still to be confirmed with clients). */
const MAX_ROWS = 5000;
const MAX_ROW_BYTES = 3900;

const UploadQuery = z
  .object({
    branchId: z.uuid(),
    filename: z.string().trim().min(1).max(255),
  })
  .strict();

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** The rows of a file as they will be stored, the unusable ones already refused. */
function prepare(rows: FileRow[]) {
  const invoices = new Map<string, FileRow[]>();
  for (const row of rows) {
    // A row without a reference is an invoice of its own, to be refused.
    const key = row.values.pos_reference ?? `\u0000${row.no}`;
    const group = invoices.get(key);
    if (group) group.push(row);
    else invoices.set(key, [row]);
  }
  const problems = new Map<number, string>();
  for (const group of invoices.values()) {
    const own = group.find((r) => r.problem);
    const tooLong = group.find((r) => Buffer.byteLength(JSON.stringify(r.values)) > MAX_ROW_BYTES);
    let problem: string | undefined;
    if (own) problem = `Row ${own.no}: ${own.problem}`;
    else if (tooLong) problem = `Row ${tooLong.no}: the row is too long.`;
    else {
      const sale = buildSale(group.map((r) => r.values));
      if ('problem' in sale) problem = sale.problem;
    }
    if (problem) for (const r of group) problems.set(r.no, problem.slice(0, 500));
  }
  return rows.map((r) => ({ ...r, problem: problems.get(r.no) }));
}

/** The job as the screen sees it: rows whose sale was invoiced before are counted on their own. */
function shown<T extends { fileSha256: unknown; companyId: string; status: string }>(
  stored: T & { rowsTotal: number; rowsIssued: number; rowsRejected: number },
) {
  const { fileSha256: _sha, companyId: _company, ...job } = stored;
  const rowsDuplicate =
    job.status === 'done' ? job.rowsTotal - job.rowsIssued - job.rowsRejected : 0;
  return { ...job, rowsDuplicate };
}

@Controller('api/uploads')
export class UploadsController {
  constructor(
    @Inject(TenantDb) private readonly tdb: TenantDb,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(CONFIG) private readonly cfg: AppConfig,
    @Inject(ImportRunner) private readonly runner: ImportRunner,
  ) {}

  /** The file is the request body (application/octet-stream). */
  @Post()
  @RequirePermission('upload.create')
  async upload(
    @Query(new ZodPipe(UploadQuery)) q: z.infer<typeof UploadQuery>,
    @Body() body: unknown,
  ) {
    const own = auth().branchId;
    if (own && q.branchId !== own) {
      throw new AppError('PERMISSION_DENIED', 'branchId', 'You can only work in your own branch.');
    }
    const db = this.tdb.get();
    const branch = await db.branch.findUnique({ where: { id: q.branchId } });
    if (!branch || branch.status !== 'active') {
      throw new AppError('NOT_FOUND', 'branchId', 'This branch is not available.');
    }
    if (!Buffer.isBuffer(body)) {
      throw new AppError('VALIDATION_FAILED', 'file', 'Send the file itself.');
    }

    let rows: ReturnType<typeof prepare>;
    try {
      const sheet = readSheet(body, {
        maxRows: MAX_ROWS + 1,
        maxColumns: 20,
        maxCellLength: 600,
      });
      rows = prepare(readRows(sheet));
    } catch (e) {
      if (e instanceof SheetError) throw new AppError('VALIDATION_FAILED', 'file', e.message);
      throw e;
    }

    const id = uuidv7();
    const fileSha256 = sha256(body);
    const rejected = rows.filter((r) => r.problem).length;
    await db.$transaction(async (tx) => {
      await tx.importJob.create({
        data: {
          id,
          companyId: companyId(),
          branchId: q.branchId,
          originalName: q.filename,
          fileSha256,
          rowsTotal: rows.length,
          rowsRejected: rejected,
          createdBy: auth().user.id,
        },
      });
      await tx.importRow.createMany({
        data: rows.map((r) => {
          const rowId = uuidv7();
          return {
            id: rowId,
            companyId: companyId(),
            importJobId: id,
            rowNo: r.no,
            posReference: (r.values.pos_reference ?? '').slice(0, 100),
            ...(r.problem
              ? {
                  status: 'rejected' as const,
                  errorCode: 'VALIDATION_FAILED',
                  errorMessage: r.problem,
                }
              : {
                  dataEnc: encryptField(this.cfg.fieldKeys, JSON.stringify(r.values), {
                    companyId: companyId(),
                    table: 'import_rows',
                    column: 'data',
                    rowId,
                  }),
                }),
          };
        }),
      });
      await this.audit.record(tx, {
        companyId: companyId(),
        module: 'uploads',
        action: 'upload.create',
        entityType: 'import_job',
        entityId: id,
        after: {
          file: q.filename,
          sha256: fileSha256.toString('hex'),
          branchId: q.branchId,
          rows: rows.length,
          rejected,
        },
      });
    });
    this.runner.kick();
    return { id, rows: rows.length, rejected };
  }

  @Get()
  @RequirePermission('upload.create')
  async list() {
    const own = auth().branchId;
    const jobs = await this.tdb.get().importJob.findMany({
      where: own ? { branchId: own } : {},
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    return jobs.map(shown);
  }

  /** The branches this user may upload for. Declared before :id. */
  @Get('options')
  @RequirePermission('upload.create')
  options() {
    return branchOptions(this.tdb.get(), auth().branchId);
  }

  @Get(':id')
  @RequirePermission('upload.create')
  async one(@Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>) {
    const { job, rows } = await this.load(p.id);
    return { ...shown(job), rows };
  }

  /** Every row of the file with what became of it. */
  @Get(':id/result')
  @RequirePermission('upload.create')
  async result(@Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>) {
    const { job, rows } = await this.load(p.id);
    const company = await this.tdb.get().company.findUniqueOrThrow({ where: { id: companyId() } });
    const branch = await this.tdb.get().branch.findUnique({ where: { id: job.branchId } });
    const data: ReportData = {
      title: `Upload result: ${job.originalName}`,
      company: {
        name: company.registeredName,
        tin: tin(company.tin, company.headOfficeBranchCode),
      },
      branch: branch?.name ?? '',
      period: null,
      generatedAt: manilaStamp(new Date()),
      generatedBy: auth().user.name,
      columns: [
        { key: 'rowNo', label: 'Row', type: 'number', width: 0.5 },
        { key: 'posReference', label: 'POS reference', width: 1.5 },
        { key: 'status', label: 'Result' },
        { key: 'serialNo', label: 'Invoice no.' },
        { key: 'error', label: 'Why not', width: 3 },
      ],
      rows: rows.map((r) => ({
        rowNo: String(r.rowNo),
        posReference: r.posReference,
        status: r.status,
        serialNo: r.serialNo ?? '',
        error: r.errorMessage ? `${r.errorCode}: ${r.errorMessage}` : '',
      })),
      totals: null,
      notes: ['"duplicate": this POS reference had already been invoiced; nothing was issued.'],
      software: {
        name: this.cfg.softwareName,
        version: this.cfg.softwareVersion,
        release: this.cfg.release,
      },
    };
    return new StreamableFile(renderReportXlsx(data), {
      type: XLSX,
      disposition: `attachment; filename="eirs-upload-${job.id}.xlsx"`,
    });
  }

  private async load(id: string) {
    const db = this.tdb.get();
    const own = auth().branchId;
    const job = await db.importJob.findUnique({ where: { id } });
    if (!job || (own && job.branchId !== own)) throw new AppError('NOT_FOUND');
    const rows = await db.importRow.findMany({
      where: { importJobId: id },
      orderBy: { rowNo: 'asc' },
      select: {
        rowNo: true,
        posReference: true,
        status: true,
        invoiceId: true,
        errorCode: true,
        errorMessage: true,
      },
    });
    const ids = rows.flatMap((r) => r.invoiceId ?? []);
    const invoices = await db.invoice.findMany({
      where: { id: { in: ids } },
      select: { id: true, serialNo: true },
    });
    const serial = new Map(invoices.map((i) => [i.id, i.serialNo]));
    return {
      job,
      rows: rows.map((r) => ({ ...r, serialNo: serial.get(r.invoiceId ?? '') ?? null })),
    };
  }
}
