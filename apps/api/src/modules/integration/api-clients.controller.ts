/**
 * API keys for POS and accounting systems (SEC-API-1, API-2). A key is shown once, when it is
 * made; only its HMAC is stored. Rotating makes a new key and lets the old one work a while.
 */
import { isIP } from 'node:net';
import { Body, Controller, Get, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { z } from 'zod';
import { createApiKey } from '@eirs/crypto';
import type { TenantClient } from '@eirs/db';
import { API_ACTIONS, AppError, uuidv7 } from '@eirs/shared';
import { AuditService } from '../../common/audit.service.js';
import { auth, companyId } from '../../common/context.js';
import { RequirePermission } from '../../common/decorators.js';
import { TenantDb } from '../../common/tenant-db.js';
import { ZodPipe } from '../../common/zod.pipe.js';
import { CONFIG, type AppConfig } from '../../config.js';
import { IdParam } from '../invoices/invoice.schema.js';

/** An address, or a range such as 203.0.113.0/24. */
export function isAddressOrRange(value: string): boolean {
  const [address = '', prefix, ...rest] = value.split('/');
  const family = isIP(address);
  if (!family || rest.length > 0) return false;
  if (prefix === undefined) return true;
  // A range of everything would switch the list off without saying so.
  return (
    /^\d{1,3}$/.test(prefix) && Number(prefix) >= 8 && Number(prefix) <= (family === 4 ? 32 : 128)
  );
}

const KeyCreate = z
  .object({
    name: z.string().trim().min(1).max(100),
    branchId: z.uuid(),
    actions: z
      .array(z.enum(API_ACTIONS))
      .min(1)
      .refine((a) => new Set(a).size === a.length, 'An action is listed twice'),
    ipAllowlist: z
      .array(z.string().trim().refine(isAddressOrRange, 'Enter an IP address or range'))
      .max(50)
      .default([]),
    rateLimitPerMin: z.number().int().min(10).max(6000).default(300),
  })
  .strict();

interface KeyRow {
  id: string;
  branchId: string;
  name: string;
  keyId: string;
  secretLast4: string;
  environment: 'test' | 'live';
  allowedActions: unknown;
  ipAllowlist: unknown;
  rateLimitPerMin: number;
  expiresAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
}

/** Everything about a key except anything that could sign in with it. */
const view = (k: KeyRow) => ({
  id: k.id,
  branchId: k.branchId,
  name: k.name,
  keyId: k.keyId,
  secretLast4: k.secretLast4,
  environment: k.environment,
  actions: k.allowedActions as string[],
  ipAllowlist: (k.ipAllowlist as string[] | null) ?? [],
  rateLimitPerMin: k.rateLimitPerMin,
  expiresAt: k.expiresAt,
  lastUsedAt: k.lastUsedAt,
  revokedAt: k.revokedAt,
  createdAt: k.createdAt,
});

@Controller('api/api-clients')
export class ApiClientsController {
  constructor(
    @Inject(TenantDb) private readonly tdb: TenantDb,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(CONFIG) private readonly cfg: AppConfig,
  ) {}

  @Get()
  @RequirePermission('apikey.manage')
  async list() {
    const rows = await this.tdb.get().apiClient.findMany({ orderBy: { createdAt: 'desc' } });
    return rows.map(view);
  }

  @Post()
  @RequirePermission('apikey.manage')
  async create(@Body(new ZodPipe(KeyCreate)) b: z.infer<typeof KeyCreate>) {
    const db = this.tdb.get();
    const branch = await db.branch.findUnique({ where: { id: b.branchId } });
    if (!branch || branch.status !== 'active') {
      throw new AppError('NOT_FOUND', 'branchId', 'This branch is not available.');
    }
    return this.make(db, b.branchId, {
      name: b.name,
      allowedActions: b.actions,
      ipAllowlist: b.ipAllowlist,
      rateLimitPerMin: b.rateLimitPerMin,
    });
  }

  /** A new key with the same settings; the old one stops after the overlap. */
  @Post(':id/rotate')
  @RequirePermission('apikey.manage')
  async rotate(@Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>) {
    const db = this.tdb.get();
    const old = await db.apiClient.findUnique({ where: { id: p.id } });
    if (!old) throw new AppError('NOT_FOUND');
    if (old.revokedAt || old.expiresAt.getTime() <= Date.now()) {
      throw new AppError('CONFLICT', undefined, 'This key no longer works. Make a new one.');
    }
    const overlapEnds = new Date(Date.now() + this.cfg.apiKeyOverlapDays * 86_400_000);
    return this.make(
      db,
      old.branchId,
      {
        name: old.name,
        allowedActions: old.allowedActions as string[],
        ipAllowlist: (old.ipAllowlist as string[] | null) ?? [],
        rateLimitPerMin: old.rateLimitPerMin,
      },
      { id: old.id, expiresAt: overlapEnds < old.expiresAt ? overlapEnds : old.expiresAt },
    );
  }

  /** Stops a key at once. Allowed while the company is read-only. */
  @Post(':id/revoke')
  @RequirePermission('apikey.manage', { allowReadOnly: true })
  @HttpCode(204)
  async revoke(@Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>) {
    await this.tdb.get().$transaction(async (tx) => {
      const key = await tx.apiClient.findUnique({ where: { id: p.id } });
      if (!key) throw new AppError('NOT_FOUND');
      if (key.revokedAt) return;
      await tx.apiClient.update({
        where: { id: p.id },
        data: { revokedAt: new Date(), updatedBy: auth().user.id },
      });
      await this.audit.record(tx, {
        companyId: companyId(),
        module: 'integration',
        action: 'apikey.revoke',
        entityType: 'api_client',
        entityId: p.id,
        after: { name: key.name, keyId: key.keyId },
      });
    });
  }

  private async make(
    db: TenantClient,
    branchId: string,
    settings: {
      name: string;
      allowedActions: string[];
      ipAllowlist: string[];
      rateLimitPerMin: number;
    },
    replaces?: { id: string; expiresAt: Date },
  ) {
    const company = await db.company.findUniqueOrThrow({ where: { id: companyId() } });
    // Test keys belong to the test company; the real one gets live keys (SEC-API-4).
    const environment = company.sandboxOf ? ('test' as const) : ('live' as const);
    const key = createApiKey(environment, this.cfg.pepper);
    const by = auth().user.id;
    const row = await db.$transaction(async (tx) => {
      const created = await tx.apiClient.create({
        data: {
          id: uuidv7(),
          companyId: companyId(),
          branchId,
          ...settings,
          keyId: key.keyId,
          secretHash: key.secretHash,
          secretLast4: key.secretLast4,
          environment,
          expiresAt: new Date(Date.now() + this.cfg.apiKeyDays * 86_400_000),
          createdBy: by,
          updatedBy: by,
        },
      });
      if (replaces) {
        await tx.apiClient.update({
          where: { id: replaces.id },
          // Told already: nobody needs a reminder about a key that has a successor.
          data: { expiresAt: replaces.expiresAt, notifiedAt: new Date(), updatedBy: by },
        });
      }
      await this.audit.record(tx, {
        companyId: companyId(),
        module: 'integration',
        action: replaces ? 'apikey.rotate' : 'apikey.create',
        entityType: 'api_client',
        entityId: created.id,
        after: {
          ...settings,
          branchId,
          keyId: key.keyId,
          environment,
          expiresAt: created.expiresAt.toISOString(),
          ...(replaces && {
            replaces: replaces.id,
            oldKeyStopsAt: replaces.expiresAt.toISOString(),
          }),
        },
      });
      return created;
    });
    // The only time the key itself is ever sent.
    return { ...view(row), key: key.fullKey };
  }
}
