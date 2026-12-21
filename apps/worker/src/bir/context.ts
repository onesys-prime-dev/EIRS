/**
 * What the BIR jobs share: the database, the field keys, the addresses BIR may be reached at, one
 * client per company and credential version (so a login is reused), and the clock check.
 */
import { createHash } from 'node:crypto';
import {
  BirClient,
  BirError,
  birClientConfig,
  birUrlFor,
  type BirClientConfig,
  type BirSettings,
  type CompanyForBir,
} from '@eirs/bir-adapter';
import type { KeyRing } from '@eirs/crypto';
import {
  loadBirCredential,
  saveBirSession,
  type BirCredentialSecrets,
  type PrismaClient,
} from '@eirs/db';
import { sntpOffsetMs } from './ntp.js';

/** How far the clock may be off before sending stops. BIR's own limit is 10 minutes (E05). */
export const CLOCK_LIMIT_MS = 8 * 60_000;
const CLOCK_CACHE_MS = 5 * 60_000;

export interface ContextOptions {
  settings: BirSettings;
  now?: () => Date;
  /** Tests: replaces the network time check. Returns the offset in ms, or null when unknown. */
  clockOffset?: () => Promise<number | null>;
  /** Tests: replaces the real wait. */
  sleep?: (ms: number) => Promise<void>;
}

/** BIR's certification portal allows one call every 10 seconds per application (E19). */
export const CERT_CALL_GAP_MS = 10_000;

export class BirContext {
  private readonly clients = new Map<string, BirClient>();
  private clock: { at: number; offset: number | null } | null = null;
  private readonly nextCall = new Map<string, number>();

  constructor(
    readonly db: PrismaClient,
    readonly ring: KeyRing,
    private readonly opts: ContextOptions,
  ) {}

  now(): Date {
    return this.opts.now ? this.opts.now() : new Date();
  }

  /**
   * Waits until this company may call BIR again. Only the certification portal is throttled; the
   * reservation is made before waiting, so the send, result and health jobs line up one after the
   * other instead of racing.
   */
  async pace(company: CompanyForBir): Promise<void> {
    if (company.birEnvironment !== 'certification') return;
    const now = this.now().getTime();
    const at = Math.max(now, this.nextCall.get(company.id) ?? 0);
    this.nextCall.set(company.id, at + CERT_CALL_GAP_MS);
    const wait = at - now;
    if (wait > 0)
      await (this.opts.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms))))(wait);
  }

  /** The address for a company's environment, or a config error saying what is wrong. */
  urlFor(company: CompanyForBir): string {
    return birUrlFor(this.opts.settings, company.birEnvironment, company);
  }

  /** Null when the credential is missing. Throws a config BirError for everything else wrong. */
  async clientFor(
    company: CompanyForBir,
  ): Promise<{ client: BirClient; cred: BirCredentialSecrets } | null> {
    const baseUrl = this.urlFor(company);
    if (!company.eisCertNumber) {
      throw new BirError('The company has no EIS certificate number yet', 'config');
    }
    const cred = await loadBirCredential(this.db, this.ring, company.id, company.birEnvironment);
    if (!cred) return null;
    if (cred.validTo && cred.validTo.getTime() < this.now().getTime()) {
      throw new BirError('The BIR credential has expired', 'config');
    }
    // Same credential, address and certificate number → same client, so the login is reused. The
    // number is sent with every call, so a corrected one must make a new client.
    const key = `${company.id}:${company.birEnvironment}:${cred.version}:${company.eisCertNumber}:${baseUrl}`;
    let client = this.clients.get(key);
    if (!client) {
      const cfg = this.configFor(company, cred, baseUrl);
      client = new BirClient(cfg, {
        now: () => this.now(),
        // The key BIR signs its callbacks with is kept for the API to check them (callback.ts).
        // Only this client does so: the probe has a login of its own and must not replace it.
        onSession: (s) =>
          saveBirSession(
            this.db,
            this.ring,
            {
              companyId: company.id,
              environment: company.birEnvironment,
              accreditationId: cfg.accreditationId,
              applicationId: cfg.applicationId,
              sessionKey: s.sessionKey,
              expiresAt: s.expiresAt,
            },
            this.now(),
          ),
      });
      this.clients.set(key, client);
      // Older versions of this company's client are no longer needed.
      for (const k of this.clients.keys()) {
        if (k.startsWith(`${company.id}:${company.birEnvironment}:`) && k !== key) {
          this.clients.delete(k);
        }
      }
    }
    return { client, cred };
  }

  /** A client of its own, for the connection probe: it never shares the sender's login. */
  async probeClient(company: CompanyForBir): Promise<BirClient | null> {
    const baseUrl = this.urlFor(company);
    if (!company.eisCertNumber) {
      throw new BirError('The company has no EIS certificate number yet', 'config');
    }
    const cred = await loadBirCredential(this.db, this.ring, company.id, company.birEnvironment);
    if (!cred) return null;
    return new BirClient(this.configFor(company, cred, baseUrl), { now: () => this.now() });
  }

  private configFor(
    company: CompanyForBir,
    cred: BirCredentialSecrets,
    baseUrl: string,
  ): BirClientConfig {
    return birClientConfig(company, cred, baseUrl);
  }

  /** Offset of this machine's clock from network time; null when it cannot be told. */
  async clockOffset(): Promise<number | null> {
    const t = this.now().getTime();
    if (this.clock && t - this.clock.at < CLOCK_CACHE_MS) return this.clock.offset;
    let offset: number | null = null;
    try {
      if (this.opts.clockOffset) offset = await this.opts.clockOffset();
      else if (this.opts.settings.ntpServer)
        offset = await sntpOffsetMs(this.opts.settings.ntpServer);
    } catch {
      offset = null; // Unreachable time server: carry on, BIR's own E05 check still applies.
    }
    this.clock = { at: t, offset };
    return offset;
  }

  /** False when the clock is too far off for BIR to accept a request. */
  async clockOk(): Promise<boolean> {
    const o = await this.clockOffset();
    return o === null || Math.abs(o) <= CLOCK_LIMIT_MS;
  }
}

export function sha256(text: string): Buffer<ArrayBuffer> {
  return Buffer.from(createHash('sha256').update(text).digest());
}
