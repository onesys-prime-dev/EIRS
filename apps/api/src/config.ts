import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { birSettingsFromEnv, type BirSettings } from '@eirs/bir-adapter';
import { keyRingFromEnv, type KeyRing } from '@eirs/crypto';
import { loadEnv, repoRoot, requireEnv } from '@eirs/db';

/** Application settings, read once at start (security-baseline §4 settings table). */
export interface AppConfig {
  mode: 'A' | 'B';
  /** BIR's result callback is answered only when this is on (BIR_CALLBACK=on). */
  birCallback: boolean;
  production: boolean;
  /** Where BIR is reached, for the connection test. */
  bir: BirSettings;
  /** Least wait between two connection tests of one company. */
  birTestCooldownMs: number;
  port: number;
  /** Address to listen on, and which proxies may say who the caller is. */
  host: string;
  trustProxy: string;
  /** Origin of the screens, e.g. https://eirs.example.ph; used for the Origin check and links. */
  appOrigin: string;
  database?: string;
  fieldKeys: KeyRing;
  blindIndexKey: Buffer<ArrayBuffer>;
  /** Pepper for API keys and recovery codes (HMAC). */
  pepper: Buffer<ArrayBuffer>;
  sessionIdleMs: number;
  sessionAbsoluteMs: number;
  stepUpMs: number;
  lockoutAttempts: number;
  lockoutMs: number;
  loginPerIpPerMinute: number;
  /** Every request from one address, signed in or not (SEC-WEB-2). */
  requestsPerIpPerMinute: number;
  apiKeyFailuresPerIpPerMinute: number;
  /** How long a key lasts, and how long the old one still works after a rotation. */
  apiKeyDays: number;
  apiKeyOverlapDays: number;
  /** How old a sale sent by a POS or a file may be and still be invoiced. */
  posSaleMaxAgeDays: number;
  /** Two-step, enrol and step-up tries per user per 5 minutes. */
  mfaPerUserPer5Min: number;
  inviteTtlMs: number;
  resetTtlMs: number;
  smtp: {
    host: string;
    port: number;
    from: string;
    requireTls: boolean;
    auth?: { user: string; pass: string };
  };
  /** Generated documents. Outside every web root; only the API reads them. */
  documentsDir: string;
  softwareName: string;
  softwareVersion: string;
  release: string;
  /** PEM of our licence key, built into client releases. Empty: licensing is not enforced. */
  licensePublicKey: string | null;
  /** Made by the installer; a licence file is bound to it. */
  installationId: string;
}

function key32(name: string): Buffer<ArrayBuffer> {
  const b = Buffer.from(requireEnv(name), 'base64');
  if (b.length < 32) throw new Error(`${name} must be at least 32 bytes (base64)`);
  return b;
}

function readIfSet(path: string | undefined): string | null {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- path from the operator's settings
  return path ? readFileSync(path, 'utf8') : null;
}

function packageVersion(): string {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed path next to this module
    const p = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      version?: string;
    };
    return p.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  loadEnv();
  const production = process.env.NODE_ENV === 'production';
  const cfg: AppConfig = {
    mode: process.env.EIRS_MODE === 'B' ? 'B' : 'A',
    birCallback: process.env.BIR_CALLBACK === 'on',
    production,
    bir: birSettingsFromEnv(),
    birTestCooldownMs: 10_000,
    port: Number(process.env.API_PORT ?? 3000),
    // Loopback unless a proxy in another container has to reach it.
    host: process.env.API_HOST ?? '127.0.0.1',
    trustProxy: process.env.TRUST_PROXY ?? 'loopback',
    appOrigin: process.env.APP_ORIGIN ?? `http://localhost:${process.env.WEB_PORT ?? 5173}`,
    // Keys given by the caller (tests) are not read from the environment.
    fieldKeys: overrides.fieldKeys ?? keyRingFromEnv(process.env),
    blindIndexKey: overrides.blindIndexKey ?? key32('BLIND_INDEX_KEY'),
    pepper: overrides.pepper ?? key32('API_KEY_PEPPER'),
    sessionIdleMs: 15 * 60_000,
    sessionAbsoluteMs: 8 * 3600_000,
    stepUpMs: 10 * 60_000,
    lockoutAttempts: 5,
    lockoutMs: 15 * 60_000,
    loginPerIpPerMinute: 20,
    requestsPerIpPerMinute: Number(process.env.REQUESTS_PER_IP_PER_MINUTE ?? 1200),
    apiKeyFailuresPerIpPerMinute: 20,
    apiKeyDays: 90,
    apiKeyOverlapDays: 14,
    posSaleMaxAgeDays: 3,
    mfaPerUserPer5Min: 10,
    inviteTtlMs: 72 * 3600_000,
    resetTtlMs: 30 * 60_000,
    smtp: {
      host: process.env.SMTP_HOST ?? '127.0.0.1',
      port: Number(process.env.SMTP_PORT ?? 1025),
      from: process.env.MAIL_FROM ?? 'eirs@localhost',
      requireTls: production,
      auth: process.env.SMTP_USER
        ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD ?? '' }
        : undefined,
    },
    documentsDir: process.env.DOCUMENT_DIR ?? join(repoRoot, 'var', 'documents'),
    softwareName: 'EIRS',
    softwareVersion: process.env.EIRS_VERSION ?? packageVersion(),
    release: process.env.EIRS_RELEASE ?? 'dev',
    licensePublicKey: readIfSet(process.env.LICENSE_PUBLIC_KEY_FILE),
    installationId: process.env.INSTALLATION_ID ?? 'development',
    ...overrides,
  };
  if (production && cfg.mode === 'A' && !cfg.licensePublicKey) {
    throw new Error('LICENSE_PUBLIC_KEY_FILE is required on a client server');
  }
  if (production && !cfg.appOrigin.startsWith('https://')) {
    throw new Error('APP_ORIGIN must be https in production');
  }
  return cfg;
}

export const CONFIG = Symbol('CONFIG');
export const PRISMA = Symbol('PRISMA');
export const MAILER = Symbol('MAILER');
