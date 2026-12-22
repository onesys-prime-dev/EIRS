import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import type { PrismaClient } from '@eirs/db';
import { AppError } from '@eirs/shared';
import { CONFIG, PRISMA, type AppConfig } from '../../config.js';
import { AccessService } from '../../common/access.service.js';
import { LicenseService } from '../../common/license.service.js';
import { AuditService } from '../../common/audit.service.js';
import { auth, ctx } from '../../common/context.js';
import { setSessionCookie } from '../../common/cookies.js';
import { SessionOnly } from '../../common/decorators.js';
import { ZodPipe } from '../../common/zod.pipe.js';
import { AuthService } from '../auth/auth.service.js';
import { PasskeysService, RegistrationBody } from '../auth/passkeys.service.js';
import { SessionsService } from '../auth/sessions.service.js';

const SwitchBody = z.object({ companyId: z.uuid() }).strict();
const PasswordBody = z
  .object({
    currentPassword: z.string().min(1).max(1024),
    newPassword: z.string().min(1).max(1024),
  })
  .strict();
const PasskeyBody = z
  .object({ name: z.string().trim().min(1).max(60), response: RegistrationBody })
  .strict();
const PasskeyParam = z.object({ id: z.uuid() }).strict();
const SessionParam = z.object({ id: z.string().regex(/^[0-9a-f]{64}$/) }).strict();

const MfaChangeBody = z
  .object({ pending: z.string().min(20).max(2000), code: z.string().regex(/^\d{6}$/) })
  .strict();

@Controller('api/me')
export class MeController {
  constructor(
    @Inject(PRISMA) private readonly db: PrismaClient,
    @Inject(CONFIG) private readonly cfg: AppConfig,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(AccessService) private readonly access: AccessService,
    @Inject(AuthService) private readonly authService: AuthService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(PasskeysService) private readonly passkeys: PasskeysService,
    @Inject(LicenseService) private readonly licenses: LicenseService,
  ) {}

  /** Changing how you sign in needs a recent step-up (SEC-AU-3). */
  private requireStepUp(): void {
    if (Date.now() - (auth().stepUpAt?.getTime() ?? 0) > this.cfg.stepUpMs) {
      throw new AppError('AUTH_STEP_UP_REQUIRED');
    }
  }

  @Get('passkeys')
  @SessionOnly()
  listPasskeys() {
    return this.passkeys.list();
  }

  @Post('passkeys/options')
  @SessionOnly()
  @HttpCode(200)
  async passkeyOptions() {
    this.requireStepUp();
    return this.passkeys.registrationOptions();
  }

  @Post('passkeys')
  @SessionOnly()
  @HttpCode(204)
  async addPasskey(@Body(new ZodPipe(PasskeyBody)) b: z.infer<typeof PasskeyBody>) {
    this.requireStepUp();
    await this.passkeys.register(b.response, b.name);
  }

  @Delete('passkeys/:id')
  @SessionOnly()
  @HttpCode(204)
  async removePasskey(@Param(new ZodPipe(PasskeyParam)) p: z.infer<typeof PasskeyParam>) {
    this.requireStepUp();
    await this.passkeys.remove(p.id);
  }

  @Get()
  @SessionOnly()
  async me() {
    const a = auth();
    const user = await this.db.user.findUniqueOrThrow({ where: { id: a.user.id } });
    const memberships = await this.db.userMembership.findMany({
      where: { userId: a.user.id, status: 'active' },
      include: {
        company: {
          select: { registeredName: true, tradeName: true, accessMode: true, sandboxOf: true },
        },
        role: true,
      },
      orderBy: { createdAt: 'asc' },
    });
    const license = await this.licenses.state();
    const grant =
      a.supportGrantId && a.companyId ? await this.access.openGrant(a.user.id, a.companyId) : null;
    const grantCompany = grant
      ? await this.db.company.findUnique({
          where: { id: grant.companyId },
          select: { registeredName: true, tradeName: true, accessMode: true, sandboxOf: true },
        })
      : null;
    return {
      /** Null where no licence applies (our hosted service). */
      license: license.enforced ? license.status : null,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        mfaEnabled: Boolean(user.mfaEnabledAt),
        lastLoginAt: user.lastLoginAt,
      },
      memberships: await Promise.all(
        memberships.map(async (m) => ({
          companyId: m.companyId,
          companyName: m.company.tradeName ?? m.company.registeredName,
          accessMode: await this.licenses.accessMode(m.company.accessMode),
          sandbox: Boolean(m.company.sandboxOf),
          role: m.role.code,
          branchId: m.branchId,
        })),
      ),
      /** Our own staff (Mode B): the platform role and what it may do. Null for client users. */
      platform: a.platform
        ? { role: a.platform.roleCode, permissions: [...a.platform.permissions].sort() }
        : null,
      /** Set while staff are inside a client company through an approved support grant. */
      support:
        grant && grantCompany
          ? {
              grantId: grant.id,
              companyId: grant.companyId,
              companyName: grantCompany.tradeName ?? grantCompany.registeredName,
              accessMode: await this.licenses.accessMode(grantCompany.accessMode),
              sandbox: Boolean(grantCompany.sandboxOf),
              ticketRef: grant.ticketRef,
              endsAt: grant.endsAt,
            }
          : null,
      activeCompanyId: a.companyId,
      role: a.roleCode,
      branchId: a.branchId,
      permissions: [...a.permissions].sort(),
      csrfToken: a.csrfSecret.toString('base64url'),
    };
  }

  /** Switch company: membership checked, session ID rotated (api-and-screens §2). */
  @Post('company')
  @SessionOnly()
  @HttpCode(200)
  async switchCompany(
    @Body(new ZodPipe(SwitchBody)) b: z.infer<typeof SwitchBody>,
    @Res({ passthrough: true }) res: Response,
  ) {
    const a = auth();
    const m = await this.access.membership(a.user.id, b.companyId);
    if (!m) throw new AppError('NOT_FOUND');
    const old = await this.db.session.findUniqueOrThrow({ where: { idHash: a.sessionHash } });
    const c = ctx();
    const { cookie, row } = await this.sessions.rotate(
      { ...old, idHash: Buffer.from(old.idHash), csrfSecret: Buffer.from(old.csrfSecret) },
      { activeCompanyId: b.companyId },
      { ip: c.ip, userAgent: c.userAgent },
    );
    setSessionCookie(res, cookie, this.cfg.sessionAbsoluteMs);
    await this.db.$transaction((tx) =>
      this.audit.record(tx, {
        companyId: b.companyId,
        module: 'auth',
        action: 'auth.company_selected',
        entityType: 'company',
        entityId: b.companyId,
      }),
    );
    return { activeCompanyId: b.companyId, csrfToken: row.csrfSecret.toString('base64url') };
  }

  @Post('password')
  @SessionOnly()
  @HttpCode(204)
  async changePassword(@Body(new ZodPipe(PasswordBody)) b: z.infer<typeof PasswordBody>) {
    await this.authService.changePassword(b.currentPassword, b.newPassword);
  }

  @Post('mfa/change')
  @SessionOnly()
  @HttpCode(200)
  startMfaChange() {
    return this.authService.startMfaChange();
  }

  @Post('mfa/change/confirm')
  @SessionOnly()
  @HttpCode(200)
  confirmMfaChange(@Body(new ZodPipe(MfaChangeBody)) b: z.infer<typeof MfaChangeBody>) {
    return this.authService.confirmMfaChange(b.pending, b.code);
  }

  @Get('sessions')
  @SessionOnly()
  async listSessions() {
    const a = auth();
    const rows = await this.db.session.findMany({
      where: { userId: a.user.id, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { lastSeenAt: 'desc' },
    });
    return rows
      .filter((s) => s.lastSeenAt.getTime() + this.cfg.sessionIdleMs > Date.now())
      .map((s) => ({
        id: Buffer.from(s.idHash).toString('hex'),
        current: Buffer.from(s.idHash).equals(a.sessionHash),
        createdAt: s.createdAt,
        lastSeenAt: s.lastSeenAt,
        ip: s.ip,
        userAgent: s.userAgent,
      }));
  }

  @Delete('sessions/:id')
  @SessionOnly()
  @HttpCode(204)
  async endSession(@Param(new ZodPipe(SessionParam)) p: z.infer<typeof SessionParam>) {
    const a = auth();
    const idHash = Buffer.from(p.id, 'hex');
    const r = await this.db.session.updateMany({
      where: { idHash, userId: a.user.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (r.count === 0) throw new AppError('NOT_FOUND');
  }
}
