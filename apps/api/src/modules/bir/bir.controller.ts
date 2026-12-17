/**
 * BIR settings, the connection light, and the transmission list (system-design §8, api-and-screens).
 * Secrets go in and never come out: the credential GET shows what is set, not the values, and the
 * audit record holds no secret.
 */
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import {
  BirClient,
  BirError,
  birClientConfig,
  birUrlFor,
  checkSigningKeyPem,
  type BirEnv,
} from '@eirs/bir-adapter';
import { loadBirCredential, saveBirCredential, type PrismaClient } from '@eirs/db';
import { AppError } from '@eirs/shared';
import { AuditService } from '../../common/audit.service.js';
import { auth, companyId } from '../../common/context.js';
import { RequirePermission } from '../../common/decorators.js';
import { TenantDb } from '../../common/tenant-db.js';
import { ZodPipe } from '../../common/zod.pipe.js';
import { CONFIG, PRISMA, type AppConfig } from '../../config.js';
import { IdParam } from '../invoices/invoice.schema.js';

const Env = z.enum(['fake', 'certification', 'live']);
const text = (max: number) => z.string().trim().min(1).max(max);
const isoDate = z.iso.date();

const CredentialBody = z
  .object({
    environment: Env,
    applicationId: text(100),
    userId: text(100),
    appKey: text(300),
    password: text(300),
    /** PEM, written once; never shown again. */
    signingPrivateKey: text(8000),
    /** BIR's public key (PEM). */
    birPublicKey: text(3000),
    eisKeyId: text(100),
    validFrom: isoDate.nullable().optional(),
    validTo: isoDate.nullable().optional(),
  })
  .strict();

const EnvironmentBody = z.object({ environment: Env }).strict();
const TestBody = z.object({ environment: Env.optional() }).strict();
const TransmissionQuery = z
  .object({
    status: z
      .enum(['pending', 'sending', 'received', 'registered', 'retrying', 'failed_needs_action'])
      .optional(),
    cursor: z.uuid().optional(),
  })
  .strict();
const AlertQuery = z.object({ open: z.enum(['true', 'false']).default('true') }).strict();

/** The rule "every document of a company is in one environment" means switching needs a clean queue. */
/** BIR's limit is 3 days. A batch still "processing" after that can be sent again; BIR's duplicate answer then settles it. */
const ABANDON_AFTER_MS = 72 * 3600_000;

const WAITING = ['pending', 'sending', 'received', 'retrying', 'failed_needs_action'] as const;

@Controller('api')
export class BirController {
  /** One connection test per company every 10 seconds (the sandbox allows one call per 10). */
  private readonly lastTest = new Map<string, number>();

  constructor(
    @Inject(TenantDb) private readonly tdb: TenantDb,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(CONFIG) private readonly cfg: AppConfig,
    @Inject(PRISMA) private readonly base: PrismaClient,
  ) {}

  /**
   * Alerts the client may see: its own, and on a server installed at the client's site also the
   * server's own (backups, certificates), which belong to no company. Never another company's.
   */
  private alertScope() {
    return {
      OR: [{ companyId: companyId() }, ...(this.cfg.mode === 'A' ? [{ companyId: null }] : [])],
    };
  }

  // ---- settings -------------------------------------------------------------------------------

  @Get('bir/credentials')
  @RequirePermission('bir.manage')
  async credentials() {
    const db = this.tdb.get();
    const company = await db.company.findUniqueOrThrow({ where: { id: companyId() } });
    const rows = await db.birCredential.findMany({
      where: { status: 'active' },
      orderBy: { environment: 'asc' },
    });
    return {
      environment: company.birEnvironment,
      eisCertNumber: company.eisCertNumber,
      sandbox: company.sandboxOf !== null,
      allowedEnvironments: (['fake', 'certification', 'live'] as const).filter(
        (e) => !(e === 'fake' && this.cfg.production) && !(e === 'live' && company.sandboxOf),
      ),
      credentials: rows.map((c) => ({
        environment: c.environment,
        version: c.version,
        applicationId: c.applicationId,
        userId: c.userId,
        eisKeyId: c.eisKeyId,
        validFrom: c.validFrom,
        validTo: c.validTo,
        createdAt: c.createdAt,
        // The secrets are set; their values are never returned.
        secretsSet: true,
      })),
    };
  }

  @Put('bir/credentials')
  @RequirePermission('bir.manage')
  async saveCredentials(@Body(new ZodPipe(CredentialBody)) b: z.infer<typeof CredentialBody>) {
    if (b.environment === 'fake' && this.cfg.production) {
      throw new AppError('VALIDATION_FAILED', 'environment', 'The fake BIR is not allowed here.');
    }
    try {
      checkSigningKeyPem(b.signingPrivateKey);
      createPublicKeyOrThrow(b.birPublicKey);
    } catch (e) {
      throw new AppError(
        'VALIDATION_FAILED',
        'signingPrivateKey',
        e instanceof BirError ? e.message : 'A key could not be read.',
      );
    }
    const db = this.tdb.get();
    const saved = await db.$transaction(async (tx) => {
      const r = await saveBirCredential(
        tx,
        this.cfg.fieldKeys,
        companyId(),
        {
          environment: b.environment,
          applicationId: b.applicationId,
          userId: b.userId,
          appKey: b.appKey,
          password: b.password,
          signingPrivateKey: b.signingPrivateKey,
          birPublicKey: b.birPublicKey,
          eisKeyId: b.eisKeyId,
          validFrom: b.validFrom ? new Date(b.validFrom) : null,
          validTo: b.validTo ? new Date(b.validTo) : null,
        },
        auth().user.id,
      );
      // No secret in the audit record: which environment, which version, which key ID.
      await this.audit.record(tx, {
        companyId: companyId(),
        module: 'bir',
        action: 'bir.credentials_saved',
        entityType: 'bir_credential',
        entityId: r.id,
        after: {
          environment: b.environment,
          version: r.version,
          applicationId: b.applicationId,
          eisKeyId: b.eisKeyId,
        },
      });
      return r;
    });
    return { environment: b.environment, version: saved.version };
  }

  @Post('bir/environment')
  @RequirePermission('bir.manage')
  @HttpCode(200)
  async switchEnvironment(@Body(new ZodPipe(EnvironmentBody)) b: z.infer<typeof EnvironmentBody>) {
    const db = this.tdb.get();
    return db.$transaction(async (tx) => {
      const company = await tx.company.findUniqueOrThrow({ where: { id: companyId() } });
      if (company.birEnvironment === b.environment) return { environment: b.environment };
      if (b.environment === 'fake' && this.cfg.production) {
        throw new AppError('VALIDATION_FAILED', 'environment', 'The fake BIR is not allowed here.');
      }
      if (b.environment === 'live' && company.sandboxOf) {
        throw new AppError(
          'VALIDATION_FAILED',
          'environment',
          'A sandbox company can never send to live BIR.',
        );
      }
      if (b.environment !== 'fake' && !company.eisCertNumber) {
        throw new AppError(
          'VALIDATION_FAILED',
          'environment',
          'Enter the EIS certificate number in the company settings first.',
        );
      }
      const cred = await tx.birCredential.count({
        where: { environment: b.environment, status: 'active' },
      });
      if (cred === 0) {
        throw new AppError(
          'VALIDATION_FAILED',
          'environment',
          `Save the ${b.environment} BIR credentials first.`,
        );
      }
      // Documents made for one environment must not leave for another.
      const waiting = await tx.eisDocument.count({ where: { status: { in: [...WAITING] } } });
      if (waiting > 0) {
        throw new AppError(
          'CONFLICT',
          undefined,
          'Some documents are still waiting for BIR or need action. Finish them before switching.',
        );
      }
      await tx.company.update({
        where: { id: companyId() },
        data: { birEnvironment: b.environment, updatedBy: auth().user.id },
      });
      await this.audit.record(tx, {
        companyId: companyId(),
        module: 'bir',
        action: 'bir.environment_changed',
        entityType: 'company',
        entityId: companyId(),
        before: { environment: company.birEnvironment },
        after: { environment: b.environment },
      });
      return { environment: b.environment };
    });
  }

  @Post('bir/test-connection')
  @RequirePermission('bir.manage')
  @HttpCode(200)
  async testConnection(@Body(new ZodPipe(TestBody)) b: z.infer<typeof TestBody>) {
    const id = companyId();
    const last = this.lastTest.get(id) ?? 0;
    if (Date.now() - last < this.cfg.birTestCooldownMs) {
      throw new AppError('RATE_LIMITED', undefined, 'Wait ten seconds between tests.');
    }
    this.lastTest.set(id, Date.now());
    const db = this.tdb.get();
    const company = await db.company.findUniqueOrThrow({ where: { id } });
    const environment: BirEnv = b.environment ?? company.birEnvironment;
    try {
      const url = birUrlFor(this.cfg.bir, environment, company);
      const cred = await loadBirCredential(db, this.cfg.fieldKeys, id, environment);
      if (!cred) return { ok: false, message: `No ${environment} credentials are saved yet.` };
      const client = new BirClient(birClientConfig(company, cred, url));
      await client.login(true);
      return { ok: true, message: 'BIR accepted the sign-in.' };
    } catch (e) {
      // What failed, never the values that were sent.
      if (e instanceof BirError) {
        const detail = e.code ? ` (${e.code})` : '';
        const hint =
          e.kind === 'network' || e.kind === 'timeout'
            ? 'BIR could not be reached.'
            : e.kind === 'config'
              ? e.message
              : `BIR refused the sign-in${detail}.`;
        return { ok: false, message: hint };
      }
      throw e;
    }
  }

  // ---- the light and the list -----------------------------------------------------------------

  /** The Online / Offline / Degraded light and what is waiting (any signed-in invoice user). */
  @Get('status')
  @RequirePermission('invoice.view')
  async status() {
    const db = this.tdb.get();
    const company = await db.company.findUniqueOrThrow({ where: { id: companyId() } });
    const [row, waiting, failed, oldest, openAlerts] = await Promise.all([
      db.systemStatus.findUnique({
        where: { key: `bir:${companyId()}:${company.birEnvironment}` },
      }),
      db.eisDocument.count({
        where: { status: { in: ['pending', 'sending', 'received', 'retrying'] } },
      }),
      db.eisDocument.count({ where: { status: 'failed_needs_action' } }),
      db.eisDocument.findFirst({
        where: { status: { in: ['pending', 'sending', 'received', 'retrying'] } },
        orderBy: { createdAt: 'asc' },
        select: { createdAt: true },
      }),
      this.base.alert.count({
        where: { resolvedAt: null, acknowledgedAt: null, ...this.alertScope() },
      }),
    ]);
    // The light is "fresh" for three minutes: a stopped worker must not leave it green.
    const fresh = row && Date.now() - row.updatedAt.getTime() < 3 * 60_000;
    const status = !row ? 'not_set_up' : fresh ? row.status : 'offline';
    return {
      status,
      environment: company.birEnvironment,
      lastOkAt: row?.lastOkAt ?? null,
      waiting,
      failed,
      oldestWaitingAt: oldest?.createdAt ?? null,
      openAlerts,
    };
  }

  @Get('transmissions')
  @RequirePermission('transmission.view')
  async transmissions(@Query(new ZodPipe(TransmissionQuery)) q: z.infer<typeof TransmissionQuery>) {
    const db = this.tdb.get();
    const rows = await db.eisDocument.findMany({
      where: q.status ? { status: q.status } : { status: { not: 'registered' } },
      orderBy: { id: 'desc' },
      take: 101,
      ...(q.cursor && { cursor: { id: q.cursor }, skip: 1 }),
    });
    const page = rows.slice(0, 100);
    const last = await db.transmission.findMany({
      where: { eisDocumentId: { in: page.map((r) => r.id) } },
      orderBy: { attemptNo: 'desc' },
    });
    const invoiceIds = page.filter((r) => r.documentType === 'invoice').map((r) => r.documentId);
    const memoIds = page.filter((r) => r.documentType === 'memo').map((r) => r.documentId);
    const [invoices, memos] = await Promise.all([
      db.invoice.findMany({
        where: { id: { in: invoiceIds } },
        select: { id: true, serialNo: true },
      }),
      db.memo.findMany({ where: { id: { in: memoIds } }, select: { id: true, serialNo: true } }),
    ]);
    const serial = new Map([...invoices, ...memos].map((d) => [d.id, d.serialNo]));
    return {
      items: page.map((r) => {
        const t = last.find((x) => x.eisDocumentId === r.id);
        return {
          id: r.id,
          documentType: r.documentType,
          documentId: r.documentId,
          serialNo: serial.get(r.documentId) ?? null,
          transClass: r.transClass,
          status: r.status,
          attempts: r.attempts,
          nextAttemptAt: r.nextAttemptAt,
          createdAt: r.createdAt,
          registeredAt: r.registeredAt,
          receivedAt: r.receivedAt,
          lastResultCode: t?.resultCode ?? null,
          lastResultMessage: t?.resultMessage ?? null,
        };
      }),
      nextCursor: rows.length > 100 ? page[page.length - 1]!.id : null,
    };
  }

  /** Back in the queue with a fresh start; the same unique ID is kept. */
  @Post('transmissions/:id/retry')
  @RequirePermission('transmission.retry')
  @HttpCode(200)
  retry(@Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>) {
    return this.tdb.get().$transaction(async (tx) => {
      const e = await tx.eisDocument.findUnique({ where: { id: p.id } });
      if (!e) throw new AppError('NOT_FOUND');
      if (e.status === 'received') {
        // A document BIR received but never registered: after 72 hours its batch is given up and
        // the document goes back in the queue with the same unique ID. If BIR did register it, its
        // duplicate answer (SYN003) is handled by the result job. Refused before 72 hours.
        const eisId = e.id;
        const open = await tx.transmission.findMany({
          where: { eisDocumentId: eisId, status: 'sent' },
        });
        const batches = await tx.transmissionBatch.findMany({
          where: { id: { in: open.map((t) => t.batchId).filter((b): b is string => b !== null) } },
        });
        const limit = Date.now() - ABANDON_AFTER_MS;
        if (open.length === 0 || batches.some((b) => b.submittedAt.getTime() > limit)) {
          throw new AppError(
            'CONFLICT',
            undefined,
            'BIR has had this less than 3 days. Wait, or ask BIR.',
          );
        }
        const now = new Date();
        await tx.transmission.updateMany({
          where: { id: { in: open.map((t) => t.id) } },
          data: {
            status: 'unknown',
            resultCode: 'ABANDONED',
            resultMessage: 'Sent again by a person after 72 hours',
            resultAt: now,
          },
        });
        for (const b of batches) {
          const left = await tx.transmission.count({ where: { batchId: b.id, status: 'sent' } });
          if (left === 0) {
            await tx.transmissionBatch.update({
              where: { id: b.id },
              data: { status: 'failed', responseCode: 'ABANDONED', nextInquiryAt: null },
            });
          }
        }
      } else if (e.status !== 'failed_needs_action') {
        throw new AppError(
          'CONFLICT',
          undefined,
          'Only a document that needs action, or that BIR has held for over 3 days, can be sent again.',
        );
      }
      const cancelled =
        e.documentType === 'invoice'
          ? await tx.invoice.count({ where: { id: e.documentId, status: 'cancelled' } })
          : await tx.memo.count({ where: { id: e.documentId, status: 'cancelled' } });
      if (cancelled > 0) throw new AppError('CONFLICT', undefined, 'The document was cancelled.');
      await tx.eisDocument.update({
        where: { id: p.id },
        data: { status: 'retrying', nextAttemptAt: new Date() },
      });
      await this.audit.record(tx, {
        companyId: companyId(),
        module: 'transmission',
        action: 'transmission.retry',
        entityType: 'eis_document',
        entityId: p.id,
        before: { status: e.status, attempts: e.attempts },
        after: { status: 'retrying' },
      });
      return { id: p.id, status: 'retrying' };
    });
  }

  // ---- alerts ---------------------------------------------------------------------------------

  @Get('alerts')
  @RequirePermission('transmission.view')
  async alerts(@Query(new ZodPipe(AlertQuery)) q: z.infer<typeof AlertQuery>) {
    const rows = await this.base.alert.findMany({
      where: { ...this.alertScope(), ...(q.open === 'true' ? { resolvedAt: null } : {}) },
      orderBy: [{ createdAt: 'desc' }],
      take: 200,
    });
    return rows.map((a) => ({
      id: a.id,
      type: a.type,
      severity: a.severity,
      message: a.message,
      createdAt: a.createdAt,
      acknowledgedAt: a.acknowledgedAt,
      resolvedAt: a.resolvedAt,
    }));
  }

  @Post('alerts/:id/acknowledge')
  @RequirePermission('alert.acknowledge')
  @HttpCode(200)
  acknowledge(@Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>) {
    return this.base.$transaction(async (tx) => {
      const a = await tx.alert.findFirst({ where: { id: p.id, ...this.alertScope() } });
      if (!a) throw new AppError('NOT_FOUND');
      if (a.acknowledgedAt) return { id: p.id };
      await tx.alert.update({
        where: { id: p.id },
        data: { acknowledgedBy: auth().user.id, acknowledgedAt: new Date() },
      });
      await this.audit.record(tx, {
        companyId: companyId(),
        module: 'transmission',
        action: 'alert.acknowledge',
        entityType: 'alert',
        entityId: p.id,
        after: { type: a.type, severity: a.severity },
      });
      return { id: p.id };
    });
  }
}

import { createPublicKey } from 'node:crypto';
function createPublicKeyOrThrow(pem: string): void {
  try {
    createPublicKey(pem);
  } catch {
    throw new BirError('BIR public key could not be read', 'config');
  }
}
