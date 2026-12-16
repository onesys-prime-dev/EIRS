import { randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { sha256 } from '@eirs/crypto';
import type { PrismaClient } from '@eirs/db';
import { CONFIG, PRISMA, type AppConfig } from '../../config.js';

export interface SessionRow {
  idHash: Buffer<ArrayBuffer>;
  userId: string;
  activeCompanyId: string | null;
  mfaPassed: boolean;
  csrfSecret: Buffer<ArrayBuffer>;
  stepUpAt: Date | null;
  createdAt: Date;
  lastSeenAt: Date;
  expiresAt: Date;
}

/**
 * Server-side sessions (SEC-AU-5; decision D-06). The cookie holds a 256-bit random value; only
 * its SHA-256 is stored. Idle 15 minutes, absolute 8 hours. A new ID after login, after two-step
 * and on company switch.
 */
@Injectable()
export class SessionsService {
  constructor(
    @Inject(PRISMA) private readonly db: PrismaClient,
    @Inject(CONFIG) private readonly cfg: AppConfig,
  ) {}

  async create(
    userId: string,
    opts: {
      mfaPassed: boolean;
      activeCompanyId?: string | null;
      ip: string | null;
      userAgent: string | null;
      createdAt?: Date;
    },
  ): Promise<{ cookie: string; row: SessionRow }> {
    const cookie = randomBytes(32).toString('base64url');
    const now = new Date();
    const createdAt = opts.createdAt ?? now;
    const row = await this.db.session.create({
      data: {
        idHash: sha256(cookie),
        userId,
        activeCompanyId: opts.activeCompanyId ?? null,
        mfaPassed: opts.mfaPassed,
        csrfSecret: randomBytes(32),
        createdAt,
        lastSeenAt: now,
        expiresAt: new Date(createdAt.getTime() + this.cfg.sessionAbsoluteMs),
        ip: opts.ip,
        userAgent: opts.userAgent?.slice(0, 255) ?? null,
      },
    });
    return { cookie, row: toRow(row) };
  }

  /** Returns the live session for a cookie value, or null (unknown, revoked, idle or expired). */
  async resolve(cookie: string | undefined): Promise<SessionRow | null> {
    if (!cookie || cookie.length > 100) return null;
    const idHash = sha256(cookie);
    const s = await this.db.session.findUnique({ where: { idHash } });
    if (!s || s.revokedAt) return null;
    const now = Date.now();
    if (s.expiresAt.getTime() <= now || s.lastSeenAt.getTime() + this.cfg.sessionIdleMs <= now) {
      await this.db.session.update({ where: { idHash }, data: { revokedAt: new Date() } });
      return null;
    }
    // Touch at most once a minute to keep writes low.
    if (now - s.lastSeenAt.getTime() > 60_000) {
      await this.db.session.update({ where: { idHash }, data: { lastSeenAt: new Date(now) } });
    }
    return toRow(s);
  }

  /** New ID with the same user; the old session ends. Keeps the absolute limit from the start. */
  async rotate(
    old: SessionRow,
    changes: { mfaPassed?: boolean; activeCompanyId?: string | null },
    meta: { ip: string | null; userAgent: string | null },
  ): Promise<{ cookie: string; row: SessionRow }> {
    await this.revoke(old.idHash);
    return this.create(old.userId, {
      mfaPassed: changes.mfaPassed ?? old.mfaPassed,
      activeCompanyId:
        changes.activeCompanyId === undefined ? old.activeCompanyId : changes.activeCompanyId,
      createdAt: old.createdAt,
      ...meta,
    });
  }

  async revoke(idHash: Uint8Array<ArrayBuffer>): Promise<void> {
    await this.db.session.updateMany({
      where: { idHash, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  /** Ends all of a user's sessions, except one if given (password change keeps the current). */
  async revokeAllForUser(userId: string, except?: Uint8Array<ArrayBuffer>): Promise<number> {
    const r = await this.db.session.updateMany({
      where: { userId, revokedAt: null, ...(except ? { NOT: { idHash: except } } : {}) },
      data: { revokedAt: new Date() },
    });
    return r.count;
  }

  async markStepUp(idHash: Uint8Array<ArrayBuffer>): Promise<void> {
    await this.db.session.update({ where: { idHash }, data: { stepUpAt: new Date() } });
  }

  absoluteMs(): number {
    return this.cfg.sessionAbsoluteMs;
  }
}

function toRow(s: {
  idHash: Uint8Array;
  userId: string;
  activeCompanyId: string | null;
  mfaPassed: boolean;
  csrfSecret: Uint8Array;
  stepUpAt: Date | null;
  createdAt: Date;
  lastSeenAt: Date;
  expiresAt: Date;
}): SessionRow {
  return {
    idHash: Buffer.from(s.idHash),
    userId: s.userId,
    activeCompanyId: s.activeCompanyId,
    mfaPassed: s.mfaPassed,
    csrfSecret: Buffer.from(s.csrfSecret),
    stepUpAt: s.stepUpAt,
    createdAt: s.createdAt,
    lastSeenAt: s.lastSeenAt,
    expiresAt: s.expiresAt,
  };
}
