import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { safeEqual } from '@eirs/crypto';
import type { PrismaClient } from '@eirs/db';
import { AppError, BRANCH_SCOPED, STEP_UP } from '@eirs/shared';
import { CONFIG, PRISMA, type AppConfig } from '../config.js';
import { SessionsService } from '../modules/auth/sessions.service.js';
import { AccessService } from './access.service.js';
import { ApiKeyService } from './api-key.service.js';
import { ACCESS, type Access } from './decorators.js';
import { ctx } from './context.js';
import { readCookie, SESSION_COOKIE } from './cookies.js';
import { RateLimiter } from './rate-limit.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
/** In read-only or closed companies only these kinds of permission pass (system-design §3.1). */
const READ_ONLY_OK = /\.(view|verify|export|download)$|^export\.full$/;

/**
 * The global guard (system-design §3.1 steps 2–6). Deny by default: a route without an access
 * rule is refused. Order: session → two-step → CSRF → company → access mode → permission →
 * branch scope → step-up.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  /** SEC-WEB-2: every route, signed in or not, has a limit per address. */
  private readonly perAddress: RateLimiter;

  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(AccessService) private readonly access: AccessService,
    @Inject(PRISMA) private readonly db: PrismaClient,
    @Inject(CONFIG) private readonly cfg: AppConfig,
    @Inject(ApiKeyService) private readonly keys: ApiKeyService,
  ) {
    this.perAddress = new RateLimiter(cfg.requestsPerIpPerMinute, 60_000);
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const rule = this.reflector.getAllAndOverride<Access | undefined>(ACCESS, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!rule) throw new AppError('PERMISSION_DENIED'); // no rule declared: never open
    const req = context.switchToHttp().getRequest<Request>();
    this.perAddress.hit(req.ip ?? 'unknown');
    if (rule.kind === 'public') return true;

    // The client API: a bearer key only. Cookies are not read, so no CSRF check is needed.
    if (rule.kind === 'apiKey') {
      ctx().apiClient = await this.keys.authenticate(
        req.headers.authorization,
        req.ip ?? null,
        rule.action,
      );
      return true;
    }

    const session = await this.sessions.resolve(readCookie(req, SESSION_COOKIE));
    if (!session) throw new AppError('AUTH_SESSION_EXPIRED');
    const user = await this.db.user.findUnique({ where: { id: session.userId } });
    if (!user || user.status !== 'active') {
      await this.sessions.revoke(session.idHash);
      throw new AppError('AUTH_SESSION_EXPIRED');
    }

    const c = ctx();
    c.auth = {
      sessionHash: session.idHash,
      user: { id: user.id, email: user.email, name: user.name },
      mfaPassed: session.mfaPassed,
      csrfSecret: session.csrfSecret,
      stepUpAt: session.stepUpAt,
      companyId: null,
      roleCode: null,
      branchId: null,
      permissions: new Set(),
      platform: null,
      supportGrantId: null,
    };
    if (user.isPlatformStaff && this.cfg.mode === 'B' && user.platformRoleId) {
      c.auth.platform = await this.access.platformRole(user.platformRoleId);
    }

    if (!SAFE_METHODS.has(req.method)) this.checkCsrf(req, session.csrfSecret);
    if (rule.kind === 'partial') return true;
    if (!session.mfaPassed) throw new AppError('AUTH_MFA_REQUIRED');

    // Our staff: Mode B only, a platform permission, no company needed (step-up for the heavy ones).
    if (rule.kind === 'platform') {
      if (this.cfg.mode !== 'B') throw new AppError('NOT_FOUND');
      if (!c.auth.platform?.permissions.has(rule.permission)) {
        throw new AppError('PERMISSION_DENIED');
      }
      if (rule.stepUp) {
        const at = session.stepUpAt?.getTime() ?? 0;
        if (Date.now() - at > this.cfg.stepUpMs) throw new AppError('AUTH_STEP_UP_REQUIRED');
      }
      return true;
    }

    if (session.activeCompanyId) {
      const m = await this.access.membership(user.id, session.activeCompanyId, { viaGrant: true });
      if (m) {
        c.auth.supportGrantId = m.supportGrantId ?? null;
        c.auth.companyId = m.companyId;
        c.auth.roleCode = m.roleCode;
        c.auth.branchId = m.branchId;
        c.auth.permissions = m.permissions;
        if (
          rule.kind === 'permission' &&
          m.accessMode !== 'active' &&
          !READ_ONLY_OK.test(rule.permission) &&
          !rule.allowReadOnly
        ) {
          throw new AppError('COMPANY_READ_ONLY');
        }
      }
    }
    if (rule.kind === 'session') return true;

    if (!c.auth.companyId) throw new AppError('COMPANY_NOT_SELECTED');
    if (!c.auth.permissions.has(rule.permission)) throw new AppError('PERMISSION_DENIED');
    if (!BRANCH_SCOPED.has(rule.permission)) c.auth.branchId = null; // branch limit applies only to these
    if (rule.stepUp || STEP_UP.has(rule.permission)) {
      const at = session.stepUpAt?.getTime() ?? 0;
      if (Date.now() - at > this.cfg.stepUpMs) throw new AppError('AUTH_STEP_UP_REQUIRED');
    }
    return true;
  }

  /** SEC-AU-6: per-session token in X-CSRF-Token, plus the Origin header when the browser sends one. */
  private checkCsrf(req: Request, secret: Buffer): void {
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== this.cfg.appOrigin) throw new AppError('CSRF_INVALID');
    const token = req.headers['x-csrf-token'];
    if (
      typeof token !== 'string' ||
      !safeEqual(Buffer.from(token), Buffer.from(secret.toString('base64url')))
    ) {
      throw new AppError('CSRF_INVALID');
    }
  }
}
