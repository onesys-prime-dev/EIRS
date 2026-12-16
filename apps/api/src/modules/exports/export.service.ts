/**
 * Full exports: queued, built in the background one at a time, kept encrypted for 7 days, then
 * deleted (system-design §11.1). The record of who asked and who downloaded stays.
 */
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  Inject,
  Injectable,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { decryptFileStream, encryptFileStream } from '@eirs/crypto';
import { appendAudit, type ExportJob, type PrismaClient } from '@eirs/db';
import { AppError } from '@eirs/shared';
import { CONFIG, MAILER, PRISMA, type AppConfig } from '../../config.js';
import { logger } from '../../common/logger.js';
import type { Mailer } from '../../common/mailer.js';
import { DocumentsService } from '../invoices/documents.service.js';
import { buildPackage } from './package.js';

const KEPT_MS = 7 * 86_400_000;

/** Passes bytes through, keeping their SHA-256 and number. */
function measure() {
  const hash = createHash('sha256');
  const seen = { bytes: 0n, sha256: () => hash.digest() };
  const stream = new PassThrough({
    transform(chunk: Buffer, _encoding, done) {
      hash.update(chunk);
      seen.bytes += BigInt(chunk.length);
      done(null, chunk);
    },
  });
  return { stream, seen };
}

async function fileSha256(path: string): Promise<Buffer> {
  const hash = createHash('sha256');
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- IDs only, see path()
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest();
}

@Injectable()
export class ExportService implements OnApplicationBootstrap, OnApplicationShutdown {
  private running: Promise<void> | null = null;
  private again = false;
  private stopping = false;
  private sweeper: NodeJS.Timeout | undefined;

  constructor(
    @Inject(PRISMA) private readonly db: PrismaClient,
    @Inject(CONFIG) private readonly cfg: AppConfig,
    @Inject(MAILER) private readonly mail: Mailer,
    @Inject(DocumentsService) private readonly documents: DocumentsService,
  ) {}

  onApplicationBootstrap(): void {
    this.kick();
    const sweep = () =>
      void this.sweep().catch((err: unknown) =>
        logger.error({ err: String(err) }, 'export clean-up failed'),
      );
    sweep();
    this.sweeper = setInterval(sweep, 3600_000);
    this.sweeper.unref();
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopping = true;
    clearInterval(this.sweeper);
    await this.running;
  }

  /** Where a job's file is: IDs only, so nothing a user typed reaches the file system. */
  private path(job: Pick<ExportJob, 'id' | 'companyId'>): string {
    return join(this.cfg.documentsDir, 'exports', job.companyId, `${job.id}.bin`);
  }

  private binding(job: Pick<ExportJob, 'id' | 'companyId'>): string {
    return `${job.companyId}|export|${job.id}`;
  }

  /** Tells every client admin: a copy of all the data is something to notice. */
  async announce(companyId: string, byName: string): Promise<void> {
    const admins = await this.db.userMembership.findMany({
      where: { companyId, status: 'active', role: { code: 'client_admin' } },
      include: { user: { select: { email: true, status: true } } },
    });
    for (const a of admins) {
      if (a.user.status !== 'active') continue;
      await this.mail.send(
        a.user.email,
        'EIRS: a full data export was requested',
        `${byName} asked for a full export of your company's data. If you did not expect this, sign in and check the audit trail.`,
      );
    }
  }

  kick(): void {
    this.again = true;
    this.running ??= this.drain()
      .catch((err: unknown) => logger.error({ err: String(err) }, 'export failed'))
      .finally(() => {
        this.running = null;
      });
  }

  private async drain(): Promise<void> {
    while (this.again && !this.stopping) {
      this.again = false;
      for (;;) {
        if (this.stopping) return;
        const job = await this.db.exportJob.findFirst({
          where: { status: { in: ['queued', 'building'] } },
          orderBy: { createdAt: 'asc' },
        });
        if (!job) break;
        try {
          await this.build(job);
        } catch (err) {
          logger.error({ jobId: job.id, err: String(err) }, 'export failed');
          await rm(`${this.path(job)}.tmp`, { force: true });
          await this.db.exportJob.update({
            where: { id: job.id },
            data: {
              status: 'failed',
              error: 'The export could not be built. Contact support.',
              finishedAt: new Date(),
            },
          });
        }
      }
    }
  }

  private async build(job: ExportJob): Promise<void> {
    await this.db.exportJob.update({ where: { id: job.id }, data: { status: 'building' } });
    const file = this.path(job);
    const temp = `${file}.tmp`;
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- IDs only
    await mkdir(join(this.cfg.documentsDir, 'exports', job.companyId), { recursive: true });
    const { stream, done } = buildPackage({
      db: this.db,
      cfg: this.cfg,
      documents: this.documents,
      companyId: job.companyId,
      requestedBy: job.requestedBy,
    });
    const zip = measure();
    const stored = measure();
    await Promise.all([
      pipeline(
        stream,
        zip.stream,
        encryptFileStream(this.cfg.fieldKeys, this.binding(job)),
        stored.stream,
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- IDs only
        createWriteStream(temp, { mode: 0o600 }),
      ),
      done,
    ]);
    const { problems } = await done;
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    await rename(temp, file);
    const zipSha256 = zip.seen.sha256();
    await this.db.$transaction(async (tx) => {
      await tx.exportJob.update({
        where: { id: job.id },
        data: {
          status: 'ready',
          finishedAt: new Date(),
          expiresAt: new Date(Date.now() + KEPT_MS),
          fileSha256: stored.seen.sha256(),
          zipSha256,
          zipSize: zip.seen.bytes,
          error: problems.length
            ? `${problems.length} document(s) could not be printed; see manifest.json.`
            : null,
        },
      });
      await appendAudit(tx, {
        companyId: job.companyId,
        actorType: 'system',
        actorName: 'export',
        module: 'exports',
        action: 'export.ready',
        entityType: 'export',
        entityId: job.id,
        after: { sha256: zipSha256.toString('hex'), problems: problems.length },
      });
    });
  }

  /** The ZIP, after checking that the stored file is the one that was written. */
  async open(job: ExportJob): Promise<Readable> {
    const file = this.path(job);
    const sum = await fileSha256(file).catch(() => null);
    if (!job.fileSha256 || !sum?.equals(job.fileSha256)) {
      logger.error(
        { event: 'export_file_mismatch', severity: 'SEV2', exportId: job.id },
        'security',
      );
      throw new AppError('INTERNAL', undefined, 'The stored export is damaged. Make a new one.');
    }
    return decryptFileStream(this.cfg.fieldKeys, this.binding(job), file);
  }

  /** Deletes the files whose 7 days are over. */
  async sweep(now = new Date()): Promise<number> {
    const due = await this.db.exportJob.findMany({
      where: { status: 'ready', expiresAt: { lte: now } },
    });
    for (const job of due) {
      await rm(this.path(job), { force: true });
      await this.db.exportJob.update({ where: { id: job.id }, data: { status: 'expired' } });
    }
    return due.length;
  }
}
