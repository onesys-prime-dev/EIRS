/**
 * The platform console (Mode B, our own staff): companies, status across companies, backup
 * reports, the running release, and support grants. system-design §5.3, api-and-screens "Platform".
 *
 * This is the one place that reads across companies. It uses the plain client (PRISMA), not the
 * company-scoped one, on purpose: every method names the company it touches, and every change is
 * written to the platform audit chain and, when a company is affected, to that company's own chain
 * so its administrator sees it.
 */
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { ensureChainHead, type PrismaClient } from '@eirs/db';
import { AppError, uuidv7 } from '@eirs/shared';
import { CONFIG, MAILER, PRISMA, type AppConfig } from '../../config.js';
import { AccessService } from '../../common/access.service.js';
import { AuditService } from '../../common/audit.service.js';
import { auth } from '../../common/context.js';
import type { Mailer } from '../../common/mailer.js';
import { AuthService } from '../auth/auth.service.js';

/** A request nobody approved within this time is dead. */
export const GRANT_REQUEST_TTL_MS = 24 * 3600_000;
export const GRANT_MIN_MINUTES = 15;
/** Support access lasts at most 4 hours (data-model: support_grants). */
export const GRANT_MAX_MINUTES = 240;

export const OnboardBody = z
  .object({
    tin: z
      .string()
      .trim()
      .regex(/^\d{9}$/, 'The TIN is 9 digits; the branch code is separate.'),
    registeredName: z.string().trim().min(1).max(255),
    tradeName: z.string().trim().max(255).optional(),
    rdoCode: z
      .string()
      .trim()
      .regex(/^\d{3,5}$/),
    addressLine: z.string().trim().min(1).max(255),
    barangay: z.string().trim().max(100).optional(),
    city: z.string().trim().min(1).max(100),
    province: z.string().trim().min(1).max(100),
    zip: z
      .string()
      .trim()
      .regex(/^\d{4}$/),
    vatRegistered: z.boolean(),
    adminEmail: z
      .email()
      .max(254)
      .transform((v) => v.toLowerCase()),
    adminName: z.string().trim().min(1).max(255),
  })
  .strict();

/** Optional search on the company list: part of a name, or the start of a TIN. */
export const ListQuery = z.object({ q: z.string().trim().max(100).optional() }).strict();
const LIST_LIMIT = 200;

function searchWhere(q: string | undefined) {
  return {
    sandboxOf: null,
    ...(q
      ? {
          OR: [
            { registeredName: { contains: q } },
            { tradeName: { contains: q } },
            { tin: { startsWith: q.replace(/\D/g, '') || '-' } },
          ],
        }
      : {}),
  };
}

export const AccessBody = z
  .object({
    accessMode: z.enum(['active', 'read_only', 'closed']),
    reason: z.string().trim().min(5).max(300),
  })
  .strict();

export const GrantBody = z
  .object({
    companyId: z.uuid(),
    ticketRef: z.string().trim().min(1).max(50),
    reason: z.string().trim().min(5).max(500),
    minutes: z.number().int().min(GRANT_MIN_MINUTES).max(GRANT_MAX_MINUTES),
  })
  .strict();

export type GrantState = 'pending' | 'active' | 'ended' | 'expired' | 'declined' | 'revoked';

interface GrantRow {
  id: string;
  staffUserId: string;
  companyId: string;
  ticketRef: string;
  reason: string;
  durationMinutes: number;
  approvedBy: string | null;
  startsAt: Date | null;
  endsAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
}

export function grantState(g: GrantRow, now = Date.now()): GrantState {
  if (g.revokedAt) return g.approvedBy ? 'revoked' : 'declined';
  if (!g.approvedBy)
    return g.createdAt.getTime() + GRANT_REQUEST_TTL_MS <= now ? 'expired' : 'pending';
  return g.endsAt && g.endsAt.getTime() > now ? 'active' : 'ended';
}

@Injectable()
export class PlatformService {
  constructor(
    @Inject(PRISMA) private readonly db: PrismaClient,
    @Inject(CONFIG) private readonly cfg: AppConfig,
    @Inject(MAILER) private readonly mail: Mailer,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(AuthService) private readonly authService: AuthService,
    @Inject(AccessService) private readonly access: AccessService,
  ) {}

  // ───────────────────────────── companies ─────────────────────────────

  async listCompanies(q?: string) {
    const where = searchWhere(q);
    const total = await this.db.company.count({ where });
    const rows = await this.db.company.findMany({
      where,
      orderBy: { registeredName: 'asc' },
      take: LIST_LIMIT,
      select: {
        id: true,
        registeredName: true,
        tradeName: true,
        tin: true,
        headOfficeBranchCode: true,
        accessMode: true,
        birEnvironment: true,
        eisCertNumber: true,
        createdAt: true,
        _count: { select: { memberships: { where: { status: 'active' } } } },
      },
    });
    const alerts = await this.db.alert.groupBy({
      by: ['companyId'],
      where: { resolvedAt: null, companyId: { not: null } },
      _count: { _all: true },
    });
    const open = new Map(alerts.map((a) => [a.companyId, a._count._all]));
    const items = rows.map((c) => ({
      id: c.id,
      name: c.tradeName ?? c.registeredName,
      registeredName: c.registeredName,
      tin: c.tin,
      branchCode: c.headOfficeBranchCode,
      accessMode: c.accessMode,
      birEnvironment: c.birEnvironment,
      eisCertified: Boolean(c.eisCertNumber),
      users: c._count.memberships,
      openAlerts: open.get(c.id) ?? 0,
      createdAt: c.createdAt,
    }));
    /** `total` can be larger than the rows shown: the screen then asks for a narrower search. */
    return { items, total };
  }

  /** Company names only, for picking one in a support request. */
  async companyChoices(q?: string) {
    const rows = await this.db.company.findMany({
      where: searchWhere(q),
      orderBy: { registeredName: 'asc' },
      take: LIST_LIMIT,
      select: { id: true, registeredName: true, tradeName: true, tin: true },
    });
    return rows.map((c) => ({ id: c.id, name: c.tradeName ?? c.registeredName, tin: c.tin }));
  }

  /** Sets up a client company with its head office and a first administrator (invited by email). */
  async onboard(b: z.infer<typeof OnboardBody>) {
    const role = await this.db.role.findUnique({ where: { code: 'client_admin' } });
    if (!role) throw new AppError('INTERNAL');
    const a = auth();
    const companyId = uuidv7();
    await ensureChainHead(this.db, companyId);
    const { userId, isNew } = await this.db.$transaction(async (tx) => {
      const exists = await tx.company.findFirst({ where: { tin: b.tin, sandboxOf: null } });
      if (exists) {
        throw new AppError('CONFLICT', 'tin', 'A company with this TIN is already set up here.');
      }
      let user = await tx.user.findUnique({ where: { email: b.adminEmail } });
      if (user?.isPlatformStaff) {
        throw new AppError(
          'VALIDATION_FAILED',
          'adminEmail',
          'Our own staff cannot be a client user.',
        );
      }
      await tx.company.create({
        data: {
          id: companyId,
          tin: b.tin,
          headOfficeBranchCode: '00000',
          registeredName: b.registeredName,
          tradeName: b.tradeName || null,
          rdoCode: b.rdoCode,
          addressLine: b.addressLine,
          barangay: b.barangay || null,
          city: b.city,
          province: b.province,
          zip: b.zip,
          vatRegistered: b.vatRegistered,
          createdBy: a.user.id,
        },
      });
      const branchId = uuidv7();
      await tx.branch.create({
        data: {
          id: branchId,
          companyId,
          branchCode: '00000',
          name: 'Head office',
          addressLine: b.addressLine,
          barangay: b.barangay || null,
          city: b.city,
          province: b.province,
          zip: b.zip,
          isHeadOffice: true,
          createdBy: a.user.id,
        },
      });
      const isNew = !user;
      user ??= await tx.user.create({
        data: {
          id: uuidv7(),
          email: b.adminEmail,
          name: b.adminName,
          status: 'invited',
          createdBy: a.user.id,
        },
      });
      await tx.userMembership.create({
        data: { id: uuidv7(), userId: user.id, companyId, roleId: role.id, createdBy: a.user.id },
      });
      const after = { tin: b.tin, registeredName: b.registeredName, headOfficeBranchId: branchId };
      await this.audit.record(tx, {
        companyId,
        module: 'company',
        action: 'company.onboarded',
        entityType: 'company',
        entityId: companyId,
        after: { ...after, adminUserId: user.id },
      });
      await this.audit.record(tx, {
        companyId: null,
        module: 'platform',
        action: 'platform.company_onboarded',
        entityType: 'company',
        entityId: companyId,
        after,
      });
      return { userId: user.id, isNew };
    });
    if (isNew) {
      const token = await this.authService.issueToken(userId, 'invite');
      await this.mail.send(
        b.adminEmail,
        'You are invited to EIRS',
        `You were invited to EIRS as the administrator of ${b.registeredName}. Set your password within 72 hours:\n${this.cfg.appOrigin}/invite#${token}`,
      );
    } else {
      await this.mail.send(
        b.adminEmail,
        'EIRS: you were added to a company',
        `You were added to ${b.registeredName} in EIRS as its administrator. Sign in to switch to it.`,
      );
    }
    return { companyId, adminInvited: isNew };
  }

  /** Active, read-only or closed. Written to both audit chains with the reason. */
  async setAccess(companyId: string, b: z.infer<typeof AccessBody>) {
    const company = await this.db.company.findFirst({ where: { id: companyId, sandboxOf: null } });
    if (!company) throw new AppError('NOT_FOUND');
    if (company.accessMode === b.accessMode) {
      throw new AppError('CONFLICT', 'accessMode', 'The company is already in that state.');
    }
    await this.db.$transaction(async (tx) => {
      await tx.company.update({
        where: { id: companyId },
        data: { accessMode: b.accessMode, updatedBy: auth().user.id },
      });
      const e = {
        module: 'platform',
        entityType: 'company',
        entityId: companyId,
        before: { accessMode: company.accessMode },
        after: { accessMode: b.accessMode, reason: b.reason },
      };
      await this.audit.record(tx, { ...e, companyId, action: 'company.access_mode_changed' });
      await this.audit.record(tx, {
        ...e,
        companyId: null,
        action: 'platform.company_access_changed',
      });
    });
    return { id: companyId, accessMode: b.accessMode };
  }

  // ───────────────────────────── status, backups, version ─────────────────────────────

  async status() {
    const started = Date.now();
    await this.db.$queryRaw`SELECT 1`;
    const [indicators, alerts, batches, transmissions] = await Promise.all([
      this.db.systemStatus.findMany({ orderBy: { key: 'asc' }, take: 200 }),
      this.db.alert.findMany({
        where: { resolvedAt: null },
        orderBy: [{ severity: 'asc' }, { createdAt: 'desc' }],
        take: 100,
      }),
      this.db.transmissionBatch.groupBy({ by: ['status'], _count: { _all: true } }),
      this.db.transmission.groupBy({ by: ['status'], _count: { _all: true } }),
    ]);
    const ids = [
      ...new Set(
        [...indicators.map((s) => s.companyId), ...alerts.map((x) => x.companyId)].filter(
          (x): x is string => x !== null,
        ),
      ),
    ];
    const names = await this.db.company.findMany({
      where: { id: { in: ids } },
      select: { id: true, registeredName: true, tradeName: true },
    });
    const nameOf = new Map(names.map((c) => [c.id, c.tradeName ?? c.registeredName]));
    const count = (rows: { status: string; _count: { _all: number } }[]) =>
      Object.fromEntries(rows.map((r) => [r.status, r._count._all]));
    return {
      database: { ok: true, ms: Date.now() - started },
      indicators: indicators.map((s) => ({
        key: s.key,
        company: s.companyId ? (nameOf.get(s.companyId) ?? null) : null,
        status: s.status,
        lastOkAt: s.lastOkAt,
        lastErrorAt: s.lastErrorAt,
        updatedAt: s.updatedAt,
      })),
      queues: { batches: count(batches), transmissions: count(transmissions) },
      alerts: alerts.map((x) => ({
        id: x.id,
        company: x.companyId ? (nameOf.get(x.companyId) ?? null) : null,
        type: x.type,
        severity: x.severity,
        message: x.message,
        createdAt: x.createdAt,
        acknowledged: Boolean(x.acknowledgedAt),
      })),
    };
  }

  async backups() {
    const runs = await this.db.backupRun.findMany({ orderBy: { startedAt: 'desc' }, take: 100 });
    const latest = new Map<string, (typeof runs)[number]>();
    for (const r of runs) if (r.status === 'ok' && !latest.has(r.kind)) latest.set(r.kind, r);
    const row = (r: (typeof runs)[number]) => ({
      id: r.id,
      kind: r.kind,
      status: r.status,
      startedAt: r.startedAt,
      finishedAt: r.finishedAt,
      sizeBytes: r.sizeBytes === null ? null : Number(r.sizeBytes),
      sha256: r.sha256 ? Buffer.from(r.sha256).toString('hex') : null,
      error: r.error,
    });
    return {
      lastGood: [...latest.values()].map(row),
      runs: runs.map(row),
    };
  }

  async version() {
    const rows = await this.db.systemSetting.findMany({
      where: { key: { startsWith: 'software.' } },
    });
    const s = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    return {
      name: s['software.name'] ?? this.cfg.softwareName,
      version: s['software.version'] ?? this.cfg.softwareVersion,
      release: s['software.release'] ?? this.cfg.release,
      mode: this.cfg.mode,
    };
  }

  // ───────────────────────────── support grants ─────────────────────────────

  async listGrants() {
    const rows = await this.db.supportGrant.findMany({ orderBy: { createdAt: 'desc' }, take: 100 });
    const ids = [...new Set(rows.flatMap((r) => [r.staffUserId, r.approvedBy ?? r.staffUserId]))];
    const [users, companies] = await Promise.all([
      this.db.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }),
      this.db.company.findMany({
        where: { id: { in: [...new Set(rows.map((r) => r.companyId))] } },
        select: { id: true, registeredName: true, tradeName: true },
      }),
    ]);
    const who = new Map(users.map((u) => [u.id, u.name]));
    const co = new Map(companies.map((c) => [c.id, c.tradeName ?? c.registeredName]));
    const me = auth();
    const mayApprove = me.platform?.permissions.has('platform.support_grant.approve') ?? false;
    const now = Date.now();
    return rows.map((g) => {
      const state = grantState(g, now);
      return {
        id: g.id,
        company: co.get(g.companyId) ?? '—',
        companyId: g.companyId,
        staff: who.get(g.staffUserId) ?? '—',
        ticketRef: g.ticketRef,
        reason: g.reason,
        minutes: g.durationMinutes,
        approvedBy: g.approvedBy ? (who.get(g.approvedBy) ?? '—') : null,
        state,
        requestedAt: g.createdAt,
        startsAt: g.startsAt,
        endsAt: g.endsAt,
        mine: g.staffUserId === me.user.id,
        canApprove: state === 'pending' && mayApprove && g.staffUserId !== me.user.id,
        canRevoke:
          (state === 'pending' || state === 'active') &&
          (mayApprove || g.staffUserId === me.user.id),
        canOpen: state === 'active' && g.staffUserId === me.user.id,
      };
    });
  }

  async requestGrant(b: z.infer<typeof GrantBody>) {
    const me = auth();
    const company = await this.db.company.findFirst({
      where: { id: b.companyId, sandboxOf: null },
    });
    if (!company) throw new AppError('NOT_FOUND');
    const mine = await this.db.supportGrant.findMany({
      where: { staffUserId: me.user.id, companyId: b.companyId, revokedAt: null },
    });
    const now = Date.now();
    if (mine.some((g) => ['pending', 'active'].includes(grantState(g, now)))) {
      throw new AppError(
        'CONFLICT',
        undefined,
        'You already have a request or open access for this company.',
      );
    }
    const id = uuidv7();
    await this.db.$transaction(async (tx) => {
      await tx.supportGrant.create({
        data: {
          id,
          staffUserId: me.user.id,
          companyId: b.companyId,
          ticketRef: b.ticketRef,
          reason: b.reason,
          durationMinutes: b.minutes,
          createdBy: me.user.id,
        },
      });
      await this.audit.record(tx, {
        companyId: null,
        module: 'platform',
        action: 'support_grant.requested',
        entityType: 'support_grant',
        entityId: id,
        after: { companyId: b.companyId, ticketRef: b.ticketRef, minutes: b.minutes },
      });
    });
    return { id };
  }

  /** A second staff member approves; the requester cannot approve their own. */
  async approveGrant(id: string) {
    const me = auth();
    const g = await this.db.supportGrant.findUnique({ where: { id } });
    if (!g) throw new AppError('NOT_FOUND');
    if (g.staffUserId === me.user.id) {
      throw new AppError(
        'PERMISSION_DENIED',
        undefined,
        'Another person has to approve your request.',
      );
    }
    if (grantState(g) !== 'pending') {
      throw new AppError('CONFLICT', undefined, 'This request is no longer waiting.');
    }
    const startsAt = new Date();
    const endsAt = new Date(startsAt.getTime() + g.durationMinutes * 60_000);
    await this.db.$transaction(async (tx) => {
      // Claim it first, so two approvers cannot both approve.
      const r = await tx.supportGrant.updateMany({
        where: { id, approvedBy: null, revokedAt: null },
        data: { approvedBy: me.user.id, startsAt, endsAt, updatedBy: me.user.id },
      });
      if (r.count !== 1)
        throw new AppError('CONFLICT', undefined, 'This request is no longer waiting.');
      const e = {
        module: 'platform',
        entityType: 'support_grant',
        entityId: id,
        supportGrantId: id,
        after: {
          staffUserId: g.staffUserId,
          ticketRef: g.ticketRef,
          startsAt: startsAt.toISOString(),
          endsAt: endsAt.toISOString(),
        },
      };
      await this.audit.record(tx, {
        ...e,
        companyId: g.companyId,
        action: 'support_grant.approved',
      });
      await this.audit.record(tx, { ...e, companyId: null, action: 'support_grant.approved' });
    });
    return { id, endsAt };
  }

  /** Approvers can end any grant or decline any request; the requester can withdraw their own. */
  async revokeGrant(id: string) {
    const me = auth();
    const g = await this.db.supportGrant.findUnique({ where: { id } });
    if (!g) throw new AppError('NOT_FOUND');
    const mayApprove = me.platform?.permissions.has('platform.support_grant.approve') ?? false;
    if (!mayApprove && g.staffUserId !== me.user.id) throw new AppError('PERMISSION_DENIED');
    const state = grantState(g);
    if (state !== 'pending' && state !== 'active') {
      throw new AppError('CONFLICT', undefined, 'This access has already ended.');
    }
    await this.db.$transaction(async (tx) => {
      const r = await tx.supportGrant.updateMany({
        where: { id, revokedAt: null },
        data: { revokedAt: new Date(), updatedBy: me.user.id },
      });
      if (r.count !== 1)
        throw new AppError('CONFLICT', undefined, 'This access has already ended.');
      const e = {
        module: 'platform',
        entityType: 'support_grant',
        entityId: id,
        supportGrantId: id,
        after: { was: state, ticketRef: g.ticketRef },
      };
      const action = state === 'active' ? 'support_grant.revoked' : 'support_grant.declined';
      // The client's own trail only needs to know about access that was really given.
      if (state === 'active') await this.audit.record(tx, { ...e, companyId: g.companyId, action });
      await this.audit.record(tx, { ...e, companyId: null, action });
    });
  }

  /** The grant a staff member is about to use: theirs, approved and still running. */
  async grantToOpen(id: string) {
    const me = auth();
    const g = await this.db.supportGrant.findUnique({ where: { id } });
    if (!g || g.staffUserId !== me.user.id) throw new AppError('NOT_FOUND');
    if (grantState(g) !== 'active') {
      throw new AppError('CONFLICT', undefined, 'This access is not open.');
    }
    return g;
  }

  /** Written in the client's own chain: who went in, under which grant. */
  async recordEntered(grantId: string, companyId: string, action: 'opened' | 'left') {
    await this.db.$transaction(async (tx) => {
      await this.audit.record(tx, {
        companyId,
        module: 'platform',
        action: `support_grant.${action}`,
        entityType: 'support_grant',
        entityId: grantId,
        supportGrantId: grantId,
      });
    });
  }

  /** Used by the controller when leaving: the grant the session was using, if any. */
  async currentGrant(userId: string, companyId: string) {
    return this.access.openGrant(userId, companyId);
  }
}
