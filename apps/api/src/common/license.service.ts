/**
 * The licence of a client-installed server (Mode A). The signed file is what counts: it is
 * checked again each time it is read, so editing the table does not extend it.
 */
import { createPublicKey, type KeyObject } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { readLicense, type LicenseData } from '@eirs/crypto';
import type { License, PrismaClient } from '@eirs/db';
import { AppError, licenseStatus, uuidv7, type LicenseStatus } from '@eirs/shared';
import { CONFIG, PRISMA, type AppConfig } from '../config.js';

export interface LicenseState {
  /** False in our hosted service, and on developer PCs without a licence key. */
  enforced: boolean;
  status: LicenseStatus;
  license: LicenseData | null;
  lastCheckAt: Date | null;
  lastCheckOkAt: Date | null;
}

type AccessMode = 'active' | 'read_only' | 'closed';

/** How long an answer is reused: every request asks. */
const CACHE_MS = 30_000;

@Injectable()
export class LicenseService {
  private readonly publicKey: KeyObject | null;
  private cached: { at: number; state: LicenseState } | null = null;

  constructor(
    @Inject(PRISMA) private readonly db: PrismaClient,
    @Inject(CONFIG) private readonly cfg: AppConfig,
  ) {
    this.publicKey =
      cfg.mode === 'A' && cfg.licensePublicKey ? createPublicKey(cfg.licensePublicKey) : null;
  }

  private row(): Promise<License | null> {
    return this.db.license.findFirst({ orderBy: { id: 'desc' } });
  }

  async state(now = new Date()): Promise<LicenseState> {
    if (this.cached && now.getTime() - this.cached.at < CACHE_MS) return this.cached.state;
    const row = this.publicKey ? await this.row() : null;
    const license = row && this.publicKey ? readLicense(this.publicKey, row.licenseFile) : null;
    const mine = !license?.installationId || license.installationId === this.cfg.installationId;
    const state: LicenseState = {
      enforced: this.publicKey !== null,
      status: this.publicKey
        ? licenseStatus(
            license && mine
              ? {
                  expiresAt: new Date(license.expiresAt),
                  lastCheckOkAt: row!.lastCheckOkAt,
                  refusedAt: row!.refusedAt,
                }
              : null,
            now,
          )
        : 'valid',
      license: mine ? license : null,
      lastCheckAt: row?.lastCheckAt ?? null,
      lastCheckOkAt: row?.lastCheckOkAt ?? null,
    };
    this.cached = { at: now.getTime(), state };
    return state;
  }

  /** What a company may do, after the licence has had its say. */
  async accessMode(of: AccessMode): Promise<AccessMode> {
    if (of !== 'active') return of;
    return (await this.state()).status === 'lapsed' ? 'read_only' : 'active';
  }

  /** Loads a licence file given by the administrator. */
  async load(file: string): Promise<void> {
    if (!this.publicKey) throw new AppError('NOT_FOUND');
    const license = readLicense(this.publicKey, file);
    if (!license) {
      throw new AppError('LICENSE_INVALID', 'license', 'This is not a genuine licence file.');
    }
    if (license.installationId && license.installationId !== this.cfg.installationId) {
      throw new AppError(
        'LICENSE_INVALID',
        'license',
        'This licence belongs to another installation.',
      );
    }
    // Loading a file is not proof that our server still renews it: an expired one gets no new
    // grace from being loaded again, and a refusal stays on record.
    const now = new Date();
    const expiresAt = new Date(license.expiresAt);
    const current = await this.row();
    const expired = expiresAt < now;
    const facts = {
      expiresAt,
      lastCheckOkAt: expired ? expiresAt : now,
      refusedAt: expired ? (current?.refusedAt ?? null) : null,
    };
    const data = {
      ...facts,
      licenseFile: file.trim(),
      licenseId: license.licenseId,
      plan: license.plan,
      status: licenseStatus(facts, now),
    };
    if (current) await this.db.license.update({ where: { id: current.id }, data });
    else await this.db.license.create({ data: { id: uuidv7(), ...data } });
    this.cached = null;
  }

  /** Read again on the next question (the daily check changes the row from the worker). */
  forget(): void {
    this.cached = null;
  }

  /** The branch limit is about real companies only: a test copy neither counts nor is held by it. */
  async checkNewBranch(companyId: string): Promise<void> {
    const { enforced, license } = await this.state();
    if (!enforced || !license) return;
    const testCopy = await this.db.company.count({
      where: { id: companyId, sandboxOf: { not: null } },
    });
    if (testCopy > 0) return;
    const branches = await this.db.branch.count({ where: { company: { sandboxOf: null } } });
    if (branches >= license.maxBranches) {
      throw new AppError(
        'LICENSE_INVALID',
        undefined,
        `Your licence covers ${license.maxBranches} branches.`,
      );
    }
  }
}
