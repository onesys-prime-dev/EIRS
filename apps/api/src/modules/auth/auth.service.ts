import { Inject, Injectable } from '@nestjs/common';
import { randomToken, sha256 } from '@eirs/crypto';
import type { PrismaClient } from '@eirs/db';
import { AppError, uuidv7 } from '@eirs/shared';
import { CONFIG, MAILER, PRISMA, type AppConfig } from '../../config.js';
import { AuditService } from '../../common/audit.service.js';
import { auth, ctx } from '../../common/context.js';
import type { Mailer } from '../../common/mailer.js';
import {
  checkTotp,
  newRecoveryCodes,
  newTotpSecret,
  openSecret,
  recoveryCodeHash,
  sealSecret,
  totpUri,
} from './mfa.js';
import { checkPasswordRules, dummyHash, hashPassword, verifyPassword } from './passwords.js';
import { PasskeysService } from './passkeys.service.js';
import { SessionsService } from './sessions.service.js';
import type { AuthenticationResponseJSON } from '@simplewebauthn/server';

export interface IssuedSession {
  cookie: string;
  csrfToken: string;
}

/**
 * Sign-in, two-step verification, step-up, invites and password reset
 * (SEC-AU-1 to AU-6; api-and-screens §2 "Authentication and profile").
 */
@Injectable()
export class AuthService {
  /** Failed tries for emails that do not exist, so they lock exactly like real accounts (AU-4). */
  private readonly unknownFails = new Map<string, { count: number; until: number }>();

  constructor(
    @Inject(PRISMA) private readonly db: PrismaClient,
    @Inject(CONFIG) private readonly cfg: AppConfig,
    @Inject(MAILER) private readonly mail: Mailer,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(PasskeysService) private readonly passkeys: PasskeysService,
  ) {}

  private meta() {
    const c = ctx();
    return { ip: c.ip, userAgent: c.userAgent };
  }

  private csrf(secret: Buffer): string {
    return secret.toString('base64url');
  }

  // ───────── login ─────────

  async login(
    emailRaw: string,
    password: string,
  ): Promise<IssuedSession & { mfaEnrolRequired: boolean; passkey: boolean }> {
    const email = emailRaw.trim().toLowerCase();
    const user = await this.db.user.findUnique({ where: { email } });
    const now = Date.now();

    if (!user || user.status !== 'active' || !user.passwordHash) {
      await verifyPassword(await dummyHash(), password); // same time as a real check
      const f = this.unknownFails.get(email);
      if (f && f.until > now) throw new AppError('AUTH_LOCKED');
      const count = (f && f.until <= now && f.until !== 0 ? 0 : (f?.count ?? 0)) + 1;
      this.unknownFails.set(
        email,
        count >= this.cfg.lockoutAttempts
          ? { count: 0, until: now + this.cfg.lockoutMs }
          : { count, until: 0 },
      );
      if (this.unknownFails.size > 50_000) {
        // Bounded memory: drop unlocked counters first, then the oldest entries.
        for (const [k, v] of this.unknownFails) if (v.until <= now) this.unknownFails.delete(k);
        for (const k of this.unknownFails.keys()) {
          if (this.unknownFails.size <= 40_000) break;
          this.unknownFails.delete(k);
        }
      }
      await this.auditPlatform('auth.login_failed', null, { email });
      throw new AppError(count >= this.cfg.lockoutAttempts ? 'AUTH_LOCKED' : 'AUTH_INVALID');
    }

    if (user.lockedUntil && user.lockedUntil.getTime() > now) {
      await verifyPassword(await dummyHash(), password);
      throw new AppError('AUTH_LOCKED');
    }

    if (!(await verifyPassword(user.passwordHash, password))) {
      const fails = user.failedLogins + 1;
      const lock = fails >= this.cfg.lockoutAttempts;
      await this.db.user.update({
        where: { id: user.id },
        data: lock
          ? { failedLogins: 0, lockedUntil: new Date(now + this.cfg.lockoutMs) }
          : { failedLogins: fails },
      });
      await this.auditPlatform(lock ? 'auth.locked' : 'auth.login_failed', user.id, { email });
      if (lock) {
        await this.mail.send(
          user.email,
          'EIRS: your account was locked',
          'Your EIRS account was locked for 15 minutes after several wrong passwords. If this was not you, tell your administrator.',
        );
        throw new AppError('AUTH_LOCKED');
      }
      throw new AppError('AUTH_INVALID');
    }

    await this.db.user.update({
      where: { id: user.id },
      data: { failedLogins: 0, lockedUntil: null },
    });
    const { cookie, row } = await this.sessions.create(user.id, {
      mfaPassed: false,
      ...this.meta(),
    });
    await this.auditPlatform('auth.password_ok', user.id, null);
    const passkey = (await this.db.webauthnCredential.count({ where: { userId: user.id } })) > 0;
    return {
      cookie,
      csrfToken: this.csrf(row.csrfSecret),
      mfaEnrolRequired: !user.mfaEnabledAt,
      passkey,
    };
  }

  // ───────── two-step ─────────

  /** First login: make a secret (not active until confirmed). Returns the otpauth URI once. */
  async enrol(): Promise<{ otpauthUri: string; secret: string }> {
    const a = auth();
    const user = await this.db.user.findUniqueOrThrow({ where: { id: a.user.id } });
    if (user.mfaEnabledAt)
      throw new AppError('CONFLICT', undefined, 'Two-step verification is already set up.');
    const secret = newTotpSecret();
    await this.db.user.update({
      where: { id: user.id },
      data: { mfaSecret: sealSecret(this.cfg.fieldKeys, user.id, secret), mfaLastStep: null },
    });
    return { otpauthUri: totpUri(secret, user.email), secret };
  }

  /** Confirms set-up with a code; returns recovery codes once and a new session ID. */
  async confirmEnrol(code: string): Promise<IssuedSession & { recoveryCodes: string[] }> {
    const a = auth();
    const user = await this.db.user.findUniqueOrThrow({ where: { id: a.user.id } });
    if (user.mfaEnabledAt || !user.mfaSecret)
      throw new AppError('CONFLICT', undefined, 'Start set-up first.');
    const step = await checkTotp(
      openSecret(this.cfg.fieldKeys, user.id, user.mfaSecret),
      code,
      null,
    );
    if (step === null) throw new AppError('AUTH_MFA_INVALID', 'code');

    const codes = newRecoveryCodes();
    await this.db.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: { mfaEnabledAt: new Date(), mfaLastStep: step },
      });
      await tx.mfaRecoveryCode.deleteMany({ where: { userId: user.id } });
      await tx.mfaRecoveryCode.createMany({
        data: codes.map((c) => ({
          id: uuidv7(),
          userId: user.id,
          codeHash: recoveryCodeHash(this.cfg.pepper, c),
        })),
      });
      await this.audit.record(tx, {
        companyId: null,
        module: 'auth',
        action: 'auth.mfa_enabled',
        entityType: 'user',
        entityId: user.id,
      });
    });
    await this.mail.send(
      user.email,
      'EIRS: two-step verification turned on',
      'Two-step verification was set up on your EIRS account. If this was not you, tell your administrator at once.',
    );
    const s = await this.passMfa();
    return { ...s, recoveryCodes: codes };
  }

  /**
   * Changing the authenticator on one's own (lost or replaced phone, with the old one still
   * working). Needs a fresh password and code (step-up). The new secret is not active until a code
   * from it is confirmed; until then nothing changes. The pending secret travels as an encrypted
   * token that only this server can open, valid for ten minutes, so no table is needed.
   */
  async startMfaChange(): Promise<{ otpauthUri: string; secret: string; pending: string }> {
    const a = auth();
    this.requireFreshStepUp(a.stepUpAt);
    const user = await this.db.user.findUniqueOrThrow({ where: { id: a.user.id } });
    if (!user.mfaEnabledAt) throw new AppError('CONFLICT', undefined, 'Set up two-step first.');
    const secret = newTotpSecret();
    const expires = Date.now() + 10 * 60_000;
    const pending = sealSecret(this.cfg.fieldKeys, `${user.id}:mfa-change`, `${expires}.${secret}`);
    return {
      otpauthUri: totpUri(secret, user.email),
      secret,
      pending: pending.toString('base64url'),
    };
  }

  /** Confirms the new authenticator with a code from it; new recovery codes, other sessions ended. */
  async confirmMfaChange(pending: string, code: string): Promise<{ recoveryCodes: string[] }> {
    const a = auth();
    this.requireFreshStepUp(a.stepUpAt);
    const user = await this.db.user.findUniqueOrThrow({ where: { id: a.user.id } });
    let secret: string;
    try {
      const [expires, ...rest] = openSecret(
        this.cfg.fieldKeys,
        `${user.id}:mfa-change`,
        Buffer.from(pending, 'base64url'),
      ).split('.');
      if (Number(expires) < Date.now()) throw new Error('expired');
      secret = rest.join('.');
    } catch {
      throw new AppError('CONFLICT', undefined, 'This set-up has expired. Start again.');
    }
    const step = await checkTotp(secret, code, null);
    if (step === null) {
      await this.auditPlatform('auth.mfa_change_failed', user.id, null);
      throw new AppError('AUTH_MFA_INVALID', 'code');
    }
    const codes = newRecoveryCodes();
    await this.db.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: { mfaSecret: sealSecret(this.cfg.fieldKeys, user.id, secret), mfaLastStep: step },
      });
      await tx.mfaRecoveryCode.deleteMany({ where: { userId: user.id } });
      await tx.mfaRecoveryCode.createMany({
        data: codes.map((c) => ({
          id: uuidv7(),
          userId: user.id,
          codeHash: recoveryCodeHash(this.cfg.pepper, c),
        })),
      });
      await this.audit.record(tx, {
        companyId: null,
        module: 'auth',
        action: 'auth.mfa_changed',
        entityType: 'user',
        entityId: user.id,
      });
    });
    await this.sessions.revokeAllForUser(user.id, a.sessionHash);
    await this.mail.send(
      user.email,
      'EIRS: your authenticator was changed',
      'The authenticator app on your EIRS account was changed, new recovery codes were made and your other sessions were ended. If this was not you, tell your administrator at once.',
    );
    return { recoveryCodes: codes };
  }

  private requireFreshStepUp(at: Date | null): void {
    if (!at || Date.now() - at.getTime() > this.cfg.stepUpMs) {
      throw new AppError('AUTH_STEP_UP_REQUIRED');
    }
  }

  /** Second step at login: a TOTP code or a recovery code. */
  async verifyMfa(input: { code?: string; recoveryCode?: string }): Promise<IssuedSession> {
    const a = auth();
    const user = await this.db.user.findUniqueOrThrow({ where: { id: a.user.id } });
    if (!user.mfaEnabledAt || !user.mfaSecret)
      throw new AppError('AUTH_MFA_REQUIRED', undefined, 'Set up two-step verification first.');

    if (input.code) {
      const step = await checkTotp(
        openSecret(this.cfg.fieldKeys, user.id, user.mfaSecret),
        input.code,
        user.mfaLastStep,
      );
      if (step === null) {
        await this.auditPlatform('auth.mfa_failed', user.id, null);
        throw new AppError('AUTH_MFA_INVALID', 'code');
      }
      // Conditional update: two requests with the same code cannot both pass.
      const r = await this.db.user.updateMany({
        where: { id: user.id, OR: [{ mfaLastStep: null }, { mfaLastStep: { lt: step } }] },
        data: { mfaLastStep: step },
      });
      if (r.count !== 1) throw new AppError('AUTH_MFA_INVALID', 'code');
    } else if (input.recoveryCode) {
      const r = await this.db.mfaRecoveryCode.updateMany({
        where: {
          userId: user.id,
          codeHash: recoveryCodeHash(this.cfg.pepper, input.recoveryCode),
          usedAt: null,
        },
        data: { usedAt: new Date() },
      });
      if (r.count !== 1) {
        await this.auditPlatform('auth.mfa_failed', user.id, { recoveryCode: true });
        throw new AppError('AUTH_MFA_INVALID', 'recoveryCode');
      }
      await this.auditPlatform('auth.recovery_code_used', user.id, null);
      await this.mail.send(
        user.email,
        'EIRS: a recovery code was used',
        'A recovery code was used to sign in to your EIRS account. If this was not you, tell your administrator at once.',
      );
    } else {
      throw new AppError('VALIDATION_FAILED', 'code');
    }
    return this.passMfa();
  }

  /** Second step at sign-in with a passkey instead of a code. */
  async verifyPasskey(response: AuthenticationResponseJSON): Promise<IssuedSession> {
    const a = auth();
    const user = await this.db.user.findUniqueOrThrow({ where: { id: a.user.id } });
    if (!user.mfaEnabledAt)
      throw new AppError('AUTH_MFA_REQUIRED', undefined, 'Set up two-step verification first.');
    if (!(await this.passkeys.verify(response, 'login'))) {
      await this.auditPlatform('auth.mfa_failed', user.id, { passkey: true });
      throw new AppError('AUTH_MFA_INVALID', undefined, 'The passkey was not accepted. Try again.');
    }
    return this.passMfa();
  }

  private async passMfa(): Promise<IssuedSession> {
    const a = auth();
    const row = await this.db.session.findUniqueOrThrow({ where: { idHash: a.sessionHash } });
    // Only one membership: make it active straight away.
    const ms = await this.db.userMembership.findMany({
      where: { userId: a.user.id, status: 'active' },
      take: 2,
    });
    const activeCompanyId = row.activeCompanyId ?? (ms.length === 1 ? ms[0]!.companyId : null);
    const { cookie, row: s } = await this.sessions.rotate(
      {
        idHash: Buffer.from(row.idHash),
        userId: row.userId,
        activeCompanyId: row.activeCompanyId,
        mfaPassed: row.mfaPassed,
        csrfSecret: Buffer.from(row.csrfSecret),
        stepUpAt: row.stepUpAt,
        createdAt: row.createdAt,
        lastSeenAt: row.lastSeenAt,
        expiresAt: row.expiresAt,
      },
      { mfaPassed: true, activeCompanyId },
      this.meta(),
    );
    await this.db.user.update({ where: { id: a.user.id }, data: { lastLoginAt: new Date() } });
    await this.auditPlatform('auth.login', a.user.id, null);
    return { cookie, csrfToken: this.csrf(s.csrfSecret) };
  }

  /** Re-check password and code before sensitive actions (SEC-AU-3). */
  async stepUp(password: string, code: string): Promise<void> {
    const a = auth();
    const user = await this.db.user.findUniqueOrThrow({ where: { id: a.user.id } });
    const okPw = user.passwordHash ? await verifyPassword(user.passwordHash, password) : false;
    const step =
      okPw && user.mfaSecret
        ? await checkTotp(
            openSecret(this.cfg.fieldKeys, user.id, user.mfaSecret),
            code,
            user.mfaLastStep,
          )
        : null;
    if (step === null) {
      await this.auditPlatform('auth.step_up_failed', user.id, null);
      throw new AppError('AUTH_INVALID');
    }
    await this.db.user.update({ where: { id: user.id }, data: { mfaLastStep: step } });
    await this.sessions.markStepUp(a.sessionHash);
    await this.auditPlatform('auth.step_up', user.id, null);
  }

  /** Step-up with the password and a passkey. */
  async stepUpWithPasskey(password: string, response: AuthenticationResponseJSON): Promise<void> {
    const a = auth();
    const user = await this.db.user.findUniqueOrThrow({ where: { id: a.user.id } });
    const okPw = user.passwordHash ? await verifyPassword(user.passwordHash, password) : false;
    if (!(okPw && (await this.passkeys.verify(response, 'step_up')))) {
      await this.auditPlatform('auth.step_up_failed', user.id, { passkey: true });
      throw new AppError('AUTH_INVALID');
    }
    await this.sessions.markStepUp(a.sessionHash);
    await this.auditPlatform('auth.step_up', user.id, { passkey: true });
  }

  async logout(): Promise<void> {
    const a = auth();
    await this.sessions.revoke(a.sessionHash);
    await this.auditPlatform('auth.logout', a.user.id, null);
  }

  // ───────── passwords, invites, reset ─────────

  async changePassword(current: string, next: string): Promise<void> {
    const a = auth();
    const user = await this.db.user.findUniqueOrThrow({ where: { id: a.user.id } });
    if (!user.passwordHash || !(await verifyPassword(user.passwordHash, current))) {
      throw new AppError('AUTH_INVALID', 'currentPassword');
    }
    checkPasswordRules(next, user);
    await this.db.user.update({
      where: { id: user.id },
      data: { passwordHash: await hashPassword(next), passwordChangedAt: new Date() },
    });
    await this.sessions.revokeAllForUser(user.id, a.sessionHash);
    await this.auditPlatform('auth.password_changed', user.id, null);
    await this.mail.send(
      user.email,
      'EIRS: your password was changed',
      'Your EIRS password was changed and your other sessions were ended. If this was not you, tell your administrator at once.',
    );
  }

  /** Creates an invite or reset token; returns the token for the link (sent by email only). */
  async issueToken(userId: string, purpose: 'invite' | 'password_reset'): Promise<string> {
    const token = randomToken(32);
    const ttl = purpose === 'invite' ? this.cfg.inviteTtlMs : this.cfg.resetTtlMs;
    await this.db.userToken.updateMany({
      where: { userId, purpose, usedAt: null },
      data: { usedAt: new Date() },
    });
    await this.db.userToken.create({
      data: {
        id: uuidv7(),
        userId,
        purpose,
        tokenHash: sha256(token),
        expiresAt: new Date(Date.now() + ttl),
      },
    });
    return token;
  }

  private async useToken(token: string, purpose: 'invite' | 'password_reset') {
    const t = await this.db.userToken.findUnique({
      where: { tokenHash: sha256(token) },
      include: { user: true },
    });
    if (!t || t.purpose !== purpose || t.usedAt || t.expiresAt.getTime() <= Date.now())
      throw new AppError('TOKEN_INVALID');
    const r = await this.db.userToken.updateMany({
      where: { id: t.id, usedAt: null },
      data: { usedAt: new Date() },
    });
    if (r.count !== 1) throw new AppError('TOKEN_INVALID');
    return t.user;
  }

  async acceptInvite(token: string, password: string, name?: string): Promise<void> {
    const t = await this.db.userToken.findUnique({
      where: { tokenHash: sha256(token) },
      include: { user: true },
    });
    if (!t || t.purpose !== 'invite' || t.usedAt || t.expiresAt.getTime() <= Date.now())
      throw new AppError('TOKEN_INVALID');
    checkPasswordRules(password, { email: t.user.email, name: name ?? t.user.name });
    const user = await this.useToken(token, 'invite');
    await this.db.user.update({
      where: { id: user.id },
      data: {
        passwordHash: await hashPassword(password),
        passwordChangedAt: new Date(),
        status: 'active',
        ...(name ? { name } : {}),
      },
    });
    await this.auditPlatform('auth.invite_accepted', user.id, null);
  }

  /** Always succeeds from the caller's view (no hint whether the email exists). */
  async forgotPassword(emailRaw: string): Promise<void> {
    const user = await this.db.user.findUnique({ where: { email: emailRaw.trim().toLowerCase() } });
    if (!user || user.status !== 'active') return;
    const token = await this.issueToken(user.id, 'password_reset');
    await this.mail.send(
      user.email,
      'EIRS: reset your password',
      `Use this link within 30 minutes to choose a new password:\n${this.cfg.appOrigin}/password/reset#${token}\n\nIf you did not ask for this, ignore this email.`,
    );
    await this.auditPlatform('auth.reset_requested', user.id, null);
  }

  async resetPassword(token: string, password: string): Promise<void> {
    const t = await this.db.userToken.findUnique({
      where: { tokenHash: sha256(token) },
      include: { user: true },
    });
    if (!t || t.purpose !== 'password_reset' || t.usedAt || t.expiresAt.getTime() <= Date.now())
      throw new AppError('TOKEN_INVALID');
    checkPasswordRules(password, t.user);
    const user = await this.useToken(token, 'password_reset');
    await this.db.user.update({
      where: { id: user.id },
      data: {
        passwordHash: await hashPassword(password),
        passwordChangedAt: new Date(),
        failedLogins: 0,
        lockedUntil: null,
      },
    });
    await this.sessions.revokeAllForUser(user.id);
    await this.auditPlatform('auth.password_reset', user.id, null);
    await this.mail.send(
      user.email,
      'EIRS: your password was reset',
      'Your EIRS password was reset and all sessions were ended. If this was not you, tell your administrator at once.',
    );
  }

  /** Sign-in events belong to no company: they go to the platform chain. */
  private async auditPlatform(
    action: string,
    userId: string | null,
    after: Record<string, unknown> | null,
  ): Promise<void> {
    await this.db.$transaction((tx) =>
      this.audit.record(tx, {
        companyId: null,
        module: 'auth',
        action,
        entityType: 'user',
        entityId: userId,
        actorId: userId,
        actorName: userId ? `user ${userId}` : 'anonymous',
        after,
      }),
    );
  }
}
