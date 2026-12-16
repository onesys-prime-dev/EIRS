import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post } from '@nestjs/common';
import { z } from 'zod';
import type { PrismaClient } from '@eirs/db';
import { AppError, ROLES, uuidv7 } from '@eirs/shared';
import { CONFIG, MAILER, PRISMA, type AppConfig } from '../../config.js';
import { AuditService } from '../../common/audit.service.js';
import { auth, companyId } from '../../common/context.js';
import { RequirePermission } from '../../common/decorators.js';
import type { Mailer } from '../../common/mailer.js';
import { TenantDb } from '../../common/tenant-db.js';
import { ZodPipe } from '../../common/zod.pipe.js';
import { AuthService } from '../auth/auth.service.js';

const COMPANY_ROLES = ROLES.filter((r) => r.scope === 'company').map((r) => r.code) as [
  string,
  ...string[],
];
const IdParam = z.object({ id: z.uuid() }).strict();
const InviteBody = z
  .object({
    email: z.string().trim().toLowerCase().email().max(254),
    name: z.string().trim().min(1).max(255),
    role: z.enum(COMPANY_ROLES),
    branchId: z.uuid().nullable().optional(),
  })
  .strict();
const PatchBody = z
  .object({ role: z.enum(COMPANY_ROLES).optional(), branchId: z.uuid().nullable().optional() })
  .strict();

@Controller('api/users')
export class UsersController {
  constructor(
    @Inject(PRISMA) private readonly base: PrismaClient,
    @Inject(TenantDb) private readonly tdb: TenantDb,
    @Inject(CONFIG) private readonly cfg: AppConfig,
    @Inject(MAILER) private readonly mail: Mailer,
    @Inject(AuthService) private readonly authService: AuthService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  private async roleId(code: string): Promise<string> {
    const r = await this.base.role.findUnique({ where: { code } });
    if (!r || r.scope !== 'company') throw new AppError('VALIDATION_FAILED', 'role');
    return r.id;
  }

  private async checkBranch(branchId: string | null | undefined): Promise<void> {
    if (!branchId) return;
    const b = await this.tdb.get().branch.findUnique({ where: { id: branchId } });
    if (!b || b.status !== 'active') throw new AppError('NOT_FOUND', 'branchId');
  }

  @Get()
  @RequirePermission('user.view')
  async list() {
    const ms = await this.tdb.get().userMembership.findMany({
      include: { user: true, role: true },
      orderBy: { createdAt: 'asc' },
    });
    return ms.map((m) => ({
      userId: m.userId,
      email: m.user.email,
      name: m.user.name,
      role: m.role.code,
      branchId: m.branchId,
      membershipStatus: m.status,
      userStatus: m.user.status,
      mfaEnabled: Boolean(m.user.mfaEnabledAt),
      lastLoginAt: m.user.lastLoginAt,
    }));
  }

  /** Quarterly access review (SEC-AZ-5): who has which role, two-step status, last sign-in. */
  @Get('access-review')
  @RequirePermission('user.view')
  async accessReview() {
    const rows = await this.list();
    return {
      companyId: companyId(),
      generatedAt: new Date().toISOString(),
      generatedBy: auth().user.email,
      rows: rows.map((r) => ({
        ...r,
        inactiveOver90Days: r.lastLoginAt
          ? Date.now() - new Date(r.lastLoginAt).getTime() > 90 * 86_400_000
          : true,
      })),
    };
  }

  @Post('invite')
  @RequirePermission('user.manage')
  async invite(@Body(new ZodPipe(InviteBody)) b: z.infer<typeof InviteBody>) {
    await this.checkBranch(b.branchId);
    const roleId = await this.roleId(b.role);
    const co = companyId();
    const { userId, isNew } = await this.tdb.get().$transaction(async (tx) => {
      let user = await tx.user.findUnique({ where: { email: b.email } });
      const isNew = !user;
      user ??= await tx.user.create({
        data: {
          id: uuidv7(),
          email: b.email,
          name: b.name,
          status: 'invited',
          createdBy: auth().user.id,
        },
      });
      const existing = await tx.userMembership.findUnique({
        where: { userId_companyId: { userId: user.id, companyId: co } },
      });
      if (existing)
        throw new AppError('CONFLICT', 'email', 'This person is already a user of this company.');
      const m = await tx.userMembership.create({
        data: {
          id: uuidv7(),
          companyId: co,
          userId: user.id,
          roleId,
          branchId: b.branchId ?? null,
          createdBy: auth().user.id,
        },
      });
      await this.audit.record(tx, {
        companyId: co,
        module: 'users',
        action: 'user.invite',
        entityType: 'user',
        entityId: user.id,
        after: { membershipId: m.id, email: b.email, role: b.role, branchId: b.branchId ?? null },
      });
      return { userId: user.id, isNew };
    });
    if (isNew) {
      const token = await this.authService.issueToken(userId, 'invite');
      await this.mail.send(
        b.email,
        'You are invited to EIRS',
        `You were invited to EIRS. Set your password within 72 hours:\n${this.cfg.appOrigin}/invite#${token}`,
      );
    } else {
      await this.mail.send(
        b.email,
        'EIRS: you were added to a company',
        'You were added to another company in EIRS. Sign in to switch to it.',
      );
    }
    return { userId, invited: isNew };
  }

  /** Role changes need a fresh password + code check (SEC-AU-3). */
  @Patch(':id')
  @RequirePermission('user.manage', { stepUp: true })
  async patch(
    @Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>,
    @Body(new ZodPipe(PatchBody)) b: z.infer<typeof PatchBody>,
  ) {
    await this.checkBranch(b.branchId);
    const roleId = b.role ? await this.roleId(b.role) : undefined;
    const co = companyId();
    return this.tdb.get().$transaction(async (tx) => {
      const m = await tx.userMembership.findUnique({
        where: { userId_companyId: { userId: p.id, companyId: co } },
        include: { role: true },
      });
      if (!m) throw new AppError('NOT_FOUND');
      if (m.role.code === 'client_admin' && b.role && b.role !== 'client_admin')
        await this.keepOneAdmin(tx, p.id);
      const after = await tx.userMembership.update({
        where: { id: m.id },
        data: {
          ...(roleId ? { roleId } : {}),
          ...(b.branchId !== undefined ? { branchId: b.branchId } : {}),
          updatedBy: auth().user.id,
        },
        include: { role: true },
      });
      await this.audit.record(tx, {
        companyId: co,
        module: 'users',
        action: 'user.change_role',
        entityType: 'user',
        entityId: p.id,
        before: { role: m.role.code, branchId: m.branchId },
        after: { role: after.role.code, branchId: after.branchId },
      });
      return { userId: p.id, role: after.role.code, branchId: after.branchId };
    });
  }

  /** Users are never deleted (SEC-AZ-5): the membership is deactivated and its sessions end. */
  @Post(':id/deactivate')
  @RequirePermission('user.manage')
  @HttpCode(204)
  async deactivate(@Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>) {
    const co = companyId();
    if (p.id === auth().user.id)
      throw new AppError('VALIDATION_FAILED', 'id', 'You cannot deactivate yourself.');
    await this.tdb.get().$transaction(async (tx) => {
      const m = await tx.userMembership.findUnique({
        where: { userId_companyId: { userId: p.id, companyId: co } },
        include: { role: true },
      });
      if (!m) throw new AppError('NOT_FOUND');
      if (m.status === 'deactivated') return;
      if (m.role.code === 'client_admin') await this.keepOneAdmin(tx, p.id);
      await tx.userMembership.update({
        where: { id: m.id },
        data: { status: 'deactivated', updatedBy: auth().user.id },
      });
      await tx.session.updateMany({
        where: { userId: p.id, activeCompanyId: co, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await this.audit.record(tx, {
        companyId: co,
        module: 'users',
        action: 'user.deactivate',
        entityType: 'user',
        entityId: p.id,
        before: { status: m.status },
        after: { status: 'deactivated' },
      });
    });
  }

  @Post(':id/reactivate')
  @RequirePermission('user.manage')
  @HttpCode(204)
  async reactivate(@Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>) {
    const co = companyId();
    await this.tdb.get().$transaction(async (tx) => {
      const m = await tx.userMembership.findUnique({
        where: { userId_companyId: { userId: p.id, companyId: co } },
        include: { user: { select: { status: true } } },
      });
      if (!m) throw new AppError('NOT_FOUND');
      if (m.status === 'active') return;
      if (m.user.status === 'deactivated') {
        throw new AppError('CONFLICT', 'id', 'This account is disabled for every company.');
      }
      await tx.userMembership.update({
        where: { id: m.id },
        data: { status: 'active', updatedBy: auth().user.id },
      });
      await this.audit.record(tx, {
        companyId: co,
        module: 'users',
        action: 'user.reactivate',
        entityType: 'user',
        entityId: p.id,
        before: { status: m.status },
        after: { status: 'active' },
      });
    });
  }

  /**
   * Clears a user's authenticator so they set it up again at next sign-in (lost phone). Two-step
   * belongs to the person, not the company, so a company admin may reset it only for someone who
   * is active in no other company; anyone else goes through support. Needs step-up.
   */
  @Post(':id/reset-mfa')
  @RequirePermission('user.manage', { stepUp: true })
  @HttpCode(204)
  async resetMfa(@Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>) {
    const co = companyId();
    if (p.id === auth().user.id) {
      throw new AppError(
        'VALIDATION_FAILED',
        'id',
        'Use My profile to change your own authenticator.',
      );
    }
    const member = await this.tdb.get().userMembership.findUnique({
      where: { userId_companyId: { userId: p.id, companyId: co } },
    });
    if (!member) throw new AppError('NOT_FOUND');
    const elsewhere = await this.base.userMembership.count({
      where: { userId: p.id, status: 'active', NOT: { companyId: co } },
    });
    if (elsewhere > 0) {
      throw new AppError(
        'CONFLICT',
        'id',
        'This person also uses another company. Ask support to reset it.',
      );
    }
    const user = await this.base.$transaction(async (tx) => {
      const u = await tx.user.update({
        where: { id: p.id },
        data: { mfaSecret: null, mfaEnabledAt: null, mfaLastStep: null },
      });
      await tx.mfaRecoveryCode.deleteMany({ where: { userId: p.id } });
      await tx.webauthnCredential.deleteMany({ where: { userId: p.id } });
      await tx.session.updateMany({
        where: { userId: p.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await this.audit.record(tx, {
        companyId: co,
        module: 'users',
        action: 'user.reset_mfa',
        entityType: 'user',
        entityId: p.id,
      });
      return u;
    });
    await this.mail.send(
      user.email,
      'EIRS: your two-step verification was reset',
      'An administrator reset your two-step verification. Set up your authenticator again the next time you sign in. If you did not ask for this, tell your administrator.',
    );
  }

  private async keepOneAdmin(
    tx: Pick<ReturnType<TenantDb['get']>, 'userMembership'>,
    leavingUserId: string,
  ): Promise<void> {
    const others = await tx.userMembership.count({
      where: { status: 'active', role: { code: 'client_admin' }, NOT: { userId: leavingUserId } },
    });
    if (others === 0) throw new AppError('LAST_ADMIN');
  }
}
