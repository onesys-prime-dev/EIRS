/**
 * Issues the invoices of uploaded files, one at a time, in the background. Every invoice goes
 * through the same checks and issue transaction as the API, recorded under the person who
 * uploaded the file. A job cut off by a restart carries on where it stopped.
 */
import {
  Inject,
  Injectable,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { decryptField } from '@eirs/crypto';
import { tenantClient, type PrismaClient, type TenantClient } from '@eirs/db';
import { AppError, ERRORS, uuidv7 } from '@eirs/shared';
import { CONFIG, PRISMA, type AppConfig } from '../../config.js';
import { AccessService } from '../../common/access.service.js';
import { requestContext, type RequestContext } from '../../common/context.js';
import { logger } from '../../common/logger.js';
import { PosSalesService } from '../client-api/pos-sales.service.js';
import { buildSale, type RowValues } from './sales-file.js';

interface Outcome {
  status: 'issued' | 'duplicate' | 'rejected';
  invoiceId?: string;
  errorCode?: string;
  errorMessage?: string;
}

interface Job {
  id: string;
  companyId: string;
  branchId: string;
  createdBy: string;
}

@Injectable()
export class ImportRunner implements OnApplicationBootstrap, OnApplicationShutdown {
  private running: Promise<void> | null = null;
  private again = false;
  private stopping = false;

  constructor(
    @Inject(PRISMA) private readonly db: PrismaClient,
    @Inject(CONFIG) private readonly cfg: AppConfig,
    @Inject(AccessService) private readonly access: AccessService,
    @Inject(PosSalesService) private readonly sales: PosSalesService,
  ) {}

  onApplicationBootstrap(): void {
    this.kick();
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopping = true;
    await this.running;
  }

  /** Starts on the waiting jobs, or notes that there is one more. */
  kick(): void {
    this.again = true;
    this.running ??= this.drain()
      .catch((err: unknown) => logger.error({ err: String(err) }, 'import failed'))
      .finally(() => {
        this.running = null;
      });
  }

  private async drain(): Promise<void> {
    while (this.again && !this.stopping) {
      this.again = false;
      for (;;) {
        if (this.stopping) return;
        const job = await this.db.importJob.findFirst({
          where: { status: { in: ['queued', 'processing'] } },
          orderBy: { createdAt: 'asc' },
        });
        if (!job) break;
        try {
          await this.process(job);
        } catch (err) {
          // Marked failed so it cannot block the files behind it.
          logger.error({ jobId: job.id, err: String(err) }, 'import job failed');
          await this.db.importJob.update({
            where: { id: job.id },
            data: { status: 'failed', finishedAt: new Date() },
          });
        }
      }
    }
  }

  /** The uploader, as if making the requests; null when they may no longer do this. */
  private async context(job: Job): Promise<RequestContext | null> {
    const user = await this.db.user.findUnique({ where: { id: job.createdBy } });
    const m = user?.status === 'active' && (await this.access.membership(user.id, job.companyId));
    if (!user || !m || m.accessMode !== 'active' || !m.permissions.has('upload.create')) {
      return null;
    }
    if (m.branchId && m.branchId !== job.branchId) return null;
    return {
      requestId: uuidv7(),
      ip: null,
      userAgent: 'file upload',
      auth: {
        sessionHash: Buffer.alloc(32),
        user: { id: user.id, email: user.email, name: user.name },
        mfaPassed: true,
        csrfSecret: Buffer.alloc(32),
        stepUpAt: null,
        companyId: job.companyId,
        roleCode: m.roleCode,
        branchId: m.branchId,
        permissions: m.permissions,
        platform: null,
        supportGrantId: null,
      },
    };
  }

  private async process(job: Job): Promise<void> {
    await this.db.importJob.update({ where: { id: job.id }, data: { status: 'processing' } });
    const db = tenantClient(this.db, job.companyId);
    const rows = await db.importRow.findMany({
      where: { importJobId: job.id, status: 'pending' },
      orderBy: { rowNo: 'asc' },
    });
    const invoices = new Map<string, typeof rows>();
    for (const row of rows) {
      const group = invoices.get(row.posReference);
      if (group) group.push(row);
      else invoices.set(row.posReference, [row]);
    }

    for (const group of invoices.values()) {
      if (this.stopping) return;
      // Asked each time: access taken away stops the rest of the file.
      const context = await this.context(job);
      let outcome: Outcome;
      if (!context) {
        outcome = {
          status: 'rejected',
          errorCode: 'PERMISSION_DENIED',
          errorMessage: 'The person who uploaded this file may no longer issue here.',
        };
      } else {
        const values = group.map(
          (r) =>
            JSON.parse(
              decryptField(this.cfg.fieldKeys, Buffer.from(r.dataEnc!), {
                companyId: job.companyId,
                table: 'import_rows',
                column: 'data',
                rowId: r.id,
              }),
            ) as RowValues,
        );
        outcome = await requestContext.run(context, () => this.issue(db, job, values));
      }
      // The row's own values, buyer details included, are not kept once it is done.
      await db.importRow.updateMany({
        where: { id: { in: group.map((r) => r.id) } },
        data: { ...outcome, dataEnc: null },
      });
    }

    const counts = await db.importRow.groupBy({
      by: ['status'],
      where: { importJobId: job.id },
      _count: { _all: true },
    });
    const count = (status: string) => counts.find((c) => c.status === status)?._count._all ?? 0;
    await db.importJob.update({
      where: { id: job.id },
      data: {
        status: 'done',
        rowsIssued: count('issued'),
        rowsRejected: count('rejected'),
        finishedAt: new Date(),
      },
    });
  }

  private async issue(db: TenantClient, job: Job, values: RowValues[]): Promise<Outcome> {
    const sale = buildSale(values);
    if ('problem' in sale) {
      return { status: 'rejected', errorCode: 'VALIDATION_FAILED', errorMessage: sale.problem };
    }
    try {
      const { id, repeated } = await this.sales.issue(
        db,
        { companyId: job.companyId, userId: job.createdBy, branchLimit: job.branchId },
        sale,
        { source: 'upload', apiClientId: null },
      );
      return { status: repeated ? 'duplicate' : 'issued', invoiceId: id };
    } catch (e) {
      if (e instanceof AppError) {
        // The message alone: the API's field names mean nothing to someone with a spreadsheet.
        return { status: 'rejected', errorCode: e.code, errorMessage: e.message.slice(0, 500) };
      }
      logger.error({ jobId: job.id, err: String(e) }, 'import row failed');
      return { status: 'rejected', errorCode: 'INTERNAL', errorMessage: ERRORS.INTERNAL.message };
    }
  }
}
