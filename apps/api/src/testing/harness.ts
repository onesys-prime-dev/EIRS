/**
 * Starts the API against DB_TEST_NAME for the HTTP tests, with made-up companies and users.
 * The exports are live bindings: they are set once startApp() has run.
 */
import 'reflect-metadata';
import { randomBytes, randomInt } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { generate } from 'otplib';
import { expect } from 'vitest';
import { KeyRing } from '@eirs/crypto';
import { createPrismaClient, ensureChainHead, loadEnv, type PrismaClient } from '@eirs/db';
import { uuidv7 } from '@eirs/shared';
import { createApp } from '../app.js';
import { loadConfig, type AppConfig } from '../config.js';
import { SESSION_COOKIE } from '../common/cookies.js';
import { MemoryMailer } from '../common/mailer.js';
import { newTotpSecret, sealSecret } from '../modules/auth/mfa.js';
import { hashPassword } from '../modules/auth/passwords.js';

loadEnv();
export const PASSWORD = 'correct horse battery staple 42';
export const run = randomBytes(4).toString('hex');

export let prisma: PrismaClient;
export let app: NestExpressApplication;
export let cfg: AppConfig;
export let base: string;
export const mailer = new MemoryMailer();

export async function startApp(overrides: Partial<AppConfig> = {}): Promise<void> {
  cfg = loadConfig({
    // Test-only keys: nothing from a real installation is used here.
    fieldKeys: KeyRing.fromEnv(randomBytes(32).toString('base64')),
    blindIndexKey: randomBytes(32),
    pepper: randomBytes(32),
    appOrigin: 'http://localhost:5173',
    documentsDir: await mkdtemp(join(tmpdir(), 'eirs-docs-')),
    loginPerIpPerMinute: 1000,
    requestsPerIpPerMinute: 100_000,
    apiKeyFailuresPerIpPerMinute: 1000,
    mfaPerUserPer5Min: 1000,
    ...overrides,
  });
  prisma = createPrismaClient({
    role: 'app',
    database: process.env.DB_TEST_NAME,
    connectionLimit: 5,
  });
  app = await createApp({ config: cfg, prisma, mailer });
  await app.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
}

export async function stopApp(): Promise<void> {
  await app?.close();
  await prisma?.$disconnect();
  if (cfg) await rm(cfg.documentsDir, { recursive: true, force: true });
}

export interface TestUser {
  id: string;
  email: string;
  secret: string;
}
export interface TestCompany {
  id: string;
  branchId: string;
  seriesId: string;
}

// ───────── a tiny HTTP client that keeps the session cookie and CSRF token ─────────

export class Client {
  cookie: string | undefined;
  csrf: string | undefined;

  async download(path: string): Promise<{ status: number; type: string | null; bytes: Buffer }> {
    const res = await fetch(base + path, {
      headers: this.cookie ? { cookie: `${SESSION_COOKIE}=${this.cookie}` } : {},
    });
    return {
      status: res.status,
      type: res.headers.get('content-type'),
      bytes: Buffer.from(await res.arrayBuffer()),
    };
  }

  async req(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<{
    status: number;
    body: Record<string, unknown>;
    headers: { get(name: string): string | null; getSetCookie(): string[] };
  }> {
    const h: Record<string, string> = { ...headers };
    if (body !== undefined) h['content-type'] = 'application/json';
    if (this.cookie) h.cookie = `${SESSION_COOKIE}=${this.cookie}`;
    if (this.csrf && !('x-csrf-token' in h)) h['x-csrf-token'] = this.csrf;
    const res = await fetch(base + path, {
      method,
      headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const c of res.headers.getSetCookie()) {
      if (!c.startsWith(`${SESSION_COOKIE}=`)) continue;
      const value = c.slice(SESSION_COOKIE.length + 1).split(';')[0] ?? '';
      this.cookie = value === '' ? undefined : decodeURIComponent(value);
    }
    const text = await res.text();
    const json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    if (typeof json.csrfToken === 'string') this.csrf = json.csrfToken;
    return { status: res.status, body: json, headers: res.headers };
  }
}

/** The current two-step code. */
export function code(u: TestUser): Promise<string> {
  return generate({ secret: u.secret });
}

/**
 * The current code, after clearing the user's last used step. Tests sign the same user in many
 * times within one 30-second step; a real user cannot reuse a code (tested on its own below).
 */
export async function fresh(u: TestUser): Promise<string> {
  await prisma.user.update({ where: { id: u.id }, data: { mfaLastStep: null } });
  return code(u);
}

export async function signIn(u: TestUser, companyId?: string): Promise<Client> {
  const c = new Client();
  const r1 = await c.req('POST', '/api/auth/login', { email: u.email, password: PASSWORD });
  expect(r1.status).toBe(200);
  const r2 = await c.req('POST', '/api/auth/mfa', { code: await fresh(u) });
  expect(r2.status).toBe(200);
  if (companyId) {
    const r3 = await c.req('POST', '/api/me/company', { companyId });
    expect(r3.status).toBe(200);
  }
  return c;
}

// ───────── made-up data ─────────

export async function makeCompany(label: string): Promise<TestCompany> {
  const id = uuidv7();
  const branchId = uuidv7();
  const seriesId = uuidv7();
  await ensureChainHead(prisma, id);
  await prisma.company.create({
    data: {
      id,
      registeredName: `Test ${label} ${run}`,
      tin: String(randomInt(100_000_000, 999_999_999)),
      headOfficeBranchCode: '00000',
      rdoCode: '050',
      addressLine: '1 Test St.',
      city: 'Test City',
      province: 'Test Province',
      zip: '1000',
      vatRegistered: true,
    },
  });
  await prisma.branch.create({
    data: {
      id: branchId,
      companyId: id,
      branchCode: '00000',
      name: 'Head office',
      addressLine: '1 Test St.',
      city: 'Test City',
      province: 'Test Province',
      zip: '1000',
      isHeadOffice: true,
    },
  });
  await prisma.documentSeries.create({
    data: {
      id: seriesId,
      companyId: id,
      branchId,
      docType: 'INVOICE',
      prefix: 'INV-',
      padding: 8,
      startNumber: 1n,
      nextNumber: 1n,
    },
  });
  return { id, branchId, seriesId };
}

export async function makeUser(
  label: string,
  memberships: { companyId: string; role: string }[],
): Promise<TestUser> {
  const id = uuidv7();
  const email = `${label}-${run}@example.test`;
  const secret = newTotpSecret();
  await prisma.user.create({
    data: {
      id,
      email,
      name: `Test ${label}`,
      status: 'active',
      passwordHash: await hashPassword(PASSWORD),
      passwordChangedAt: new Date(),
      mfaSecret: sealSecret(cfg.fieldKeys, id, secret),
      mfaEnabledAt: new Date(),
    },
  });
  for (const m of memberships) {
    const role = await prisma.role.findUniqueOrThrow({ where: { code: m.role } });
    await prisma.userMembership.create({
      data: { id: uuidv7(), userId: id, companyId: m.companyId, roleId: role.id },
    });
  }
  return { id, email, secret };
}

/** One of our own staff (Mode B): a platform role, no membership in any company. */
export async function makeStaff(
  label: string,
  roleCode: 'esp_admin' | 'esp_support',
): Promise<TestUser> {
  const u = await makeUser(label, []);
  const role = await prisma.role.findUniqueOrThrow({ where: { code: roleCode } });
  await prisma.user.update({
    where: { id: u.id },
    data: { isPlatformStaff: true, platformRoleId: role.id },
  });
  return u;
}
