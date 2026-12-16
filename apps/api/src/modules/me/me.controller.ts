import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import type { PrismaClient } from '@eirs/db';
import { AppError } from '@eirs/shared';
import { CONFIG, PRISMA, type AppConfig } from '../../config.js';
import { AccessService } from '../../common/access.service.js';
import { AuditService } from '../../common/audit.service.js';
import { auth, ctx } from '../../common/context.js';
import { setSessionCookie } from '../../common/cookies.js';
import { SessionOnly } from '../../common/decorators.js';
import { ZodPipe } from '../../common/zod.pipe.js';
import { AuthService } from '../auth/auth.service.js';
import { SessionsService } from '../auth/sessions.service.js';

const SwitchBody = z.object({ companyId: z.uuid() }).strict();
const PasswordBody = z
  .object({
    currentPassword: z.string().min(1).max(1024),
    newPassword: z.string().min(1).max(1024),
  })
  .strict();
const SessionParam = z.object({ id: z.string().regex(/^[0-9a-f]{64}$/) }).strict();

@Controller('api/me')
export class MeController {
  constructor(
    @Inject(PRISMA) private readonly db: PrismaClient,
    @Inject(CONFIG) private readonly cfg: AppConfig,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(AccessService) private readonly access: AccessService,
    @Inject(AuthService) private readonly authService: AuthService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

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
    return {
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        mfaEnabled: Boolean(user.mfaEnabledAt),
        lastLoginAt: user.lastLoginAt,
      },
      memberships: memberships.map((m) => ({
        companyId: m.companyId,
        companyName: m.company.tradeName ?? m.company.registeredName,
        accessMode: m.company.accessMode,
        sandbox: Boolean(m.company.sandboxOf),
        role: m.role.code,
        branchId: m.branchId,
      })),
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
