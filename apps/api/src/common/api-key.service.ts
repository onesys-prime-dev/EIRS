/**
 * Signs in a client API call by its key (SEC-API-1, API-2, API-5): the key fixes the company,
 * the branch, what may be done and whether it is test or live.
 */
import { BlockList, isIP } from 'node:net';
import { Inject, Injectable } from '@nestjs/common';
import { parseApiKey, verifyApiKeySecret } from '@eirs/crypto';
import type { PrismaClient } from '@eirs/db';
import { AppError, type ApiAction } from '@eirs/shared';
import { CONFIG, PRISMA, type AppConfig } from '../config.js';
import type { ApiClientState } from './context.js';
import { logger } from './logger.js';
import { RateLimiter } from './rate-limit.js';
import { LicenseService } from './license.service.js';

/** Actions that change nothing, so a read-only company still allows them. */
const READING: ReadonlySet<ApiAction> = new Set(['invoice.read', 'invoice.pdf', 'product.read']);

/** True when the address is one of the listed addresses or inside one of the listed ranges. */
export function addressAllowed(list: readonly string[], ip: string): boolean {
  const block = new BlockList();
  for (const entry of list) {
    const [address = '', prefix] = entry.split('/');
    const family = isIP(address) === 6 ? 'ipv6' : 'ipv4';
    if (prefix === undefined) block.addAddress(address, family);
    else block.addSubnet(address, Number(prefix), family);
  }
  // An IPv4 caller may arrive as "::ffff:1.2.3.4".
  const plain = ip.startsWith('::ffff:') && ip.includes('.') ? ip.slice(7) : ip;
  return block.check(plain, isIP(plain) === 6 ? 'ipv6' : 'ipv4');
}

@Injectable()
export class ApiKeyService {
  private readonly limits = new Map<number, RateLimiter>();
  private readonly failures: RateLimiter;

  constructor(
    @Inject(PRISMA) private readonly db: PrismaClient,
    @Inject(CONFIG) private readonly cfg: AppConfig,
    @Inject(LicenseService) private readonly licenses: LicenseService,
  ) {
    this.failures = new RateLimiter(cfg.apiKeyFailuresPerIpPerMinute, 60_000);
  }

  /** `action` is what the route needs; null means any valid key. */
  async authenticate(
    header: string | undefined,
    ip: string | null,
    action: ApiAction | null,
  ): Promise<ApiClientState> {
    const parsed = header?.startsWith('Bearer ') ? parseApiKey(header.slice(7).trim()) : null;
    const key = parsed
      ? await this.db.apiClient.findUnique({
          where: { keyId: parsed.keyId },
          include: { company: { select: { accessMode: true, sandboxOf: true } } },
        })
      : null;
    const refuse = (reason: string): never => {
      // One answer for every reason, and a limit on guessing from one address.
      this.failures.hit(ip ?? 'unknown');
      logger.warn({ event: 'api_key_refused', reason, keyId: parsed?.keyId, ip }, 'security');
      throw new AppError('API_KEY_INVALID');
    };

    if (!parsed || !key) return refuse('unknown');
    if (!verifyApiKeySecret(parsed.secret, key.secretHash, this.cfg.pepper)) {
      return refuse('secret');
    }
    if (key.revokedAt) return refuse('revoked');
    if (key.expiresAt.getTime() <= Date.now()) return refuse('expired');
    // A test key must sit in a test company and a live key in a real one (SEC-API-4).
    const environment = key.company.sandboxOf ? 'test' : 'live';
    if (key.environment !== environment || parsed.env !== environment) return refuse('environment');
    const allowed = key.ipAllowlist as string[] | null;
    if (allowed?.length && !addressAllowed(allowed, ip ?? '')) return refuse('address');

    this.limit(key.rateLimitPerMin).hit(key.id);

    const actions = new Set(key.allowedActions as ApiAction[]);
    if (action && !actions.has(action)) throw new AppError('ACTION_NOT_ALLOWED');
    if (
      action &&
      !READING.has(action) &&
      (await this.licenses.accessMode(key.company.accessMode)) !== 'active'
    ) {
      throw new AppError('COMPANY_READ_ONLY');
    }
    // At most one write a minute for each key.
    if (!key.lastUsedAt || Date.now() - key.lastUsedAt.getTime() > 60_000) {
      await this.db.apiClient.update({ where: { id: key.id }, data: { lastUsedAt: new Date() } });
    }
    return {
      id: key.id,
      name: key.name,
      keyId: key.keyId,
      companyId: key.companyId,
      branchId: key.branchId,
      environment,
      actions,
      expiresAt: key.expiresAt,
    };
  }

  private limit(perMinute: number): RateLimiter {
    let limiter = this.limits.get(perMinute);
    if (!limiter) {
      limiter = new RateLimiter(perMinute, 60_000);
      this.limits.set(perMinute, limiter);
    }
    return limiter;
  }
}
