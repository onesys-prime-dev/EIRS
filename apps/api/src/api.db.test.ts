/**
 * The screens' API end to end over HTTP against DB_TEST_NAME (Step 1 exit checks): sign-in and
 * two-step, CSRF, session time-out and rotation, lockout, company separation, role permissions,
 * step-up, and the audit chain. All data is made up and uses fresh IDs and emails per run.
 */
import 'reflect-metadata';
import { randomBytes, randomInt } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { generate } from 'otplib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { KeyRing } from '@eirs/crypto';
import { createPrismaClient, ensureChainHead, loadEnv, type PrismaClient } from '@eirs/db';
import { ROLES, uuidv7, type Permission } from '@eirs/shared';
import { createApp } from './app.js';
import { loadConfig, type AppConfig } from './config.js';
import { SESSION_COOKIE } from './common/cookies.js';
import { MemoryMailer } from './common/mailer.js';
import { newTotpSecret, sealSecret } from './modules/auth/mfa.js';
import { hashPassword } from './modules/auth/passwords.js';
import { listRoutes } from './testing/routes.js';

loadEnv();
const PASSWORD = 'correct horse battery staple 42';
const run = randomBytes(4).toString('hex');

let prisma: PrismaClient;
let app: NestExpressApplication;
let cfg: AppConfig;
let base: string;
const mailer = new MemoryMailer();

interface TestUser {
  id: string;
  email: string;
  secret: string;
}
interface TestCompany {
  id: string;
  branchId: string;
  seriesId: string;
}

// ───────── a tiny HTTP client that keeps the session cookie and CSRF token ─────────

class Client {
  cookie: string | undefined;
  csrf: string | undefined;

  async req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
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
function code(u: TestUser): Promise<string> {
  return generate({ secret: u.secret });
}

/**
 * The current code, after clearing the user's last used step. Tests sign the same user in many
 * times within one 30-second step; a real user cannot reuse a code (tested on its own below).
 */
async function fresh(u: TestUser): Promise<string> {
  await prisma.user.update({ where: { id: u.id }, data: { mfaLastStep: null } });
  return code(u);
}

async function signIn(u: TestUser, companyId?: string): Promise<Client> {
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

async function makeCompany(label: string): Promise<TestCompany> {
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

async function makeUser(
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

let A: TestCompany;
let B: TestCompany;
let adminA: TestUser;
let encoderA: TestUser;
let adminB: TestUser;
let lockMe: TestUser;
/** Accountant in A, auditor in B: no company is chosen for them at sign-in. */
let twoCo: TestUser;

beforeAll(async () => {
  cfg = loadConfig({
    // Test-only keys: nothing from a real installation is used here.
    fieldKeys: KeyRing.fromEnv(randomBytes(32).toString('base64')),
    blindIndexKey: randomBytes(32),
    pepper: randomBytes(32),
    appOrigin: 'http://localhost:5173',
    loginPerIpPerMinute: 1000,
    mfaPerUserPer5Min: 1000,
  });
  prisma = createPrismaClient({
    role: 'app',
    database: process.env.DB_TEST_NAME,
    connectionLimit: 5,
  });
  A = await makeCompany('A');
  B = await makeCompany('B');
  adminA = await makeUser('admin-a', [{ companyId: A.id, role: 'client_admin' }]);
  encoderA = await makeUser('encoder-a', [{ companyId: A.id, role: 'encoder' }]);
  adminB = await makeUser('admin-b', [{ companyId: B.id, role: 'client_admin' }]);
  lockMe = await makeUser('lock-me', [{ companyId: A.id, role: 'encoder' }]);
  twoCo = await makeUser('two-co', [
    { companyId: A.id, role: 'accountant' },
    { companyId: B.id, role: 'auditor' },
  ]);

  app = await createApp({ config: cfg, prisma, mailer });
  await app.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
});

afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

// ───────── tests ─────────

describe('public routes and headers', () => {
  it('health and version need no session and send the security headers', async () => {
    const c = new Client();
    const h = await c.req('GET', '/api/health');
    expect(h.status).toBe(200);
    expect(h.body).toEqual({ status: 'ok' });
    expect(h.headers.get('cache-control')).toBe('no-store');
    expect(h.headers.get('content-security-policy')).toBe(
      "default-src 'none';frame-ancestors 'none';base-uri 'none';form-action 'none'",
    );
    expect(h.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
    expect(h.headers.get('x-powered-by')).toBeNull();
    const v = await c.req('GET', '/api/version');
    expect(v.status).toBe(200);
    expect(v.body.name).toBe('EIRS');
  });

  it('an unknown route is 404 with the error shape', async () => {
    const r = await new Client().req('GET', '/api/nope');
    expect(r.status).toBe(404);
    expect(r.body).toMatchObject({ error: { code: 'NOT_FOUND' } });
  });
});

describe('sign-in', () => {
  it('refuses a protected route without a session', async () => {
    const r = await new Client().req('GET', '/api/company');
    expect(r.status).toBe(401);
    expect(r.body).toMatchObject({ error: { code: 'AUTH_SESSION_EXPIRED' } });
  });

  it('gives the same answer for a wrong password and an unknown email', async () => {
    const r1 = await new Client().req('POST', '/api/auth/login', {
      email: adminA.email,
      password: 'wrong password here',
    });
    const r2 = await new Client().req('POST', '/api/auth/login', {
      email: `nobody-${run}@example.test`,
      password: 'wrong password here',
    });
    expect(r1.status).toBe(401);
    expect(r2.status).toBe(401);
    expect(r1.body.error).toMatchObject({ code: 'AUTH_INVALID' });
    expect((r1.body.error as { message: string }).message).toBe(
      (r2.body.error as { message: string }).message,
    );
  });

  it('a password alone does not open company data (two-step required)', async () => {
    const c = new Client();
    const r = await c.req('POST', '/api/auth/login', { email: adminA.email, password: PASSWORD });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ mfaRequired: true, mfaEnrolRequired: false });
    const s = await c.req('GET', '/api/me');
    expect(s.status).toBe(401);
    expect(s.body).toMatchObject({ error: { code: 'AUTH_MFA_REQUIRED' } });
  });

  it('a wrong two-step code is refused', async () => {
    const c = new Client();
    await c.req('POST', '/api/auth/login', { email: adminA.email, password: PASSWORD });
    const r = await c.req('POST', '/api/auth/mfa', { code: '000000' });
    expect(r.status).toBe(401);
  });

  it('the session ID changes after two-step, and the old one stops working', async () => {
    const c = new Client();
    await c.req('POST', '/api/auth/login', { email: adminA.email, password: PASSWORD });
    const before = c.cookie;
    await c.req('POST', '/api/auth/mfa', { code: await fresh(adminA) });
    expect(c.cookie).toBeDefined();
    expect(c.cookie).not.toBe(before);
    const old = new Client();
    old.cookie = before;
    expect((await old.req('GET', '/api/me')).status).toBe(401);
    expect((await c.req('GET', '/api/me')).status).toBe(200);
  });

  it('a session idle for more than 15 minutes ends', async () => {
    const c = await signIn(adminA);
    expect((await c.req('GET', '/api/me')).status).toBe(200);
    const { sha256 } = await import('@eirs/crypto');
    await prisma.session.update({
      where: { idHash: sha256(c.cookie!) },
      data: { lastSeenAt: new Date(Date.now() - 16 * 60_000) },
    });
    expect((await c.req('GET', '/api/me')).status).toBe(401);
  });

  it('logout ends the session', async () => {
    const c = await signIn(adminA);
    const cookie = c.cookie;
    expect((await c.req('POST', '/api/auth/logout')).status).toBe(204);
    const again = new Client();
    again.cookie = cookie;
    expect((await again.req('GET', '/api/me')).status).toBe(401);
  });

  it('locks the account after 5 wrong passwords, even for the right password', async () => {
    const c = new Client();
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) {
      statuses.push(
        (
          await c.req('POST', '/api/auth/login', {
            email: lockMe.email,
            password: `wrong-${i}-password`,
          })
        ).status,
      );
    }
    expect(statuses).toEqual([401, 401, 401, 401, 423]);
    const r = await c.req('POST', '/api/auth/login', { email: lockMe.email, password: PASSWORD });
    expect(r.status).toBe(423);
    expect(mailer.sent.some((m) => m.to === lockMe.email && m.subject.includes('locked'))).toBe(
      true,
    );
  });
});

describe('CSRF', () => {
  it('a change without the CSRF token is refused', async () => {
    const c = await signIn(adminA, A.id);
    const r = await c.req(
      'PATCH',
      '/api/company',
      { city: 'Elsewhere' },
      { 'x-csrf-token': 'not-the-token' },
    );
    expect(r.status).toBe(403);
    expect(r.body).toMatchObject({ error: { code: 'CSRF_INVALID' } });
  });

  it('a change from another origin is refused', async () => {
    const c = await signIn(adminA, A.id);
    const r = await c.req(
      'PATCH',
      '/api/company',
      { city: 'Elsewhere' },
      { origin: 'https://evil.example' },
    );
    expect(r.status).toBe(403);
  });
});

describe('company separation (SEC-AZ-3)', () => {
  let a: Client;
  beforeAll(async () => {
    a = await signIn(adminA, A.id);
  });

  it('sees only its own company and branches', async () => {
    const co = await a.req('GET', '/api/company');
    expect(co.status).toBe(200);
    expect(co.body.id).toBe(A.id);
    const br = await a.req('GET', '/api/branches');
    const ids = (br.body as unknown as { id: string }[]).map((b) => b.id);
    expect(ids).toContain(A.branchId);
    expect(ids).not.toContain(B.branchId);
  });

  it("another company's branch and series look like they do not exist", async () => {
    expect((await a.req('GET', `/api/branches/${B.branchId}`)).status).toBe(404);
    expect(
      (await a.req('PATCH', `/api/branches/${B.branchId}`, { name: 'Taken over' })).status,
    ).toBe(404);
    expect((await a.req('PATCH', `/api/series/${B.seriesId}`, { status: 'closed' })).status).toBe(
      404,
    );
    const b = await prisma.branch.findUniqueOrThrow({ where: { id: B.branchId } });
    expect(b.name).toBe('Head office');
  });

  it('cannot switch into a company it is not a member of', async () => {
    const r = await a.req('POST', '/api/me/company', { companyId: B.id });
    expect(r.status).toBe(404);
  });

  it("cannot create a series on another company's branch", async () => {
    const r = await a.req('POST', '/api/series', {
      branchId: B.branchId,
      docType: 'CREDIT_MEMO',
      prefix: 'CM-',
      padding: 8,
      startNumber: 1,
    });
    expect(r.status).toBe(404);
  });

  it("the audit trail shows only the company's own entries", async () => {
    const b = await signIn(adminB, B.id);
    await b.req('PATCH', '/api/company', { tradeName: `B trade ${run}` });
    const r = await a.req('GET', '/api/audit?limit=100');
    expect(r.status).toBe(200);
    const items = (r.body.items ?? []) as { rowHash: string }[];
    expect(items.length).toBeGreaterThan(0);
    const own = await prisma.auditLog.findMany({
      where: { companyId: A.id },
      select: { rowHash: true },
    });
    const ownHashes = new Set(own.map((o) => Buffer.from(o.rowHash).toString('hex')));
    expect(items.every((i) => ownHashes.has(i.rowHash))).toBe(true);
    expect(JSON.stringify(items)).not.toContain(`B trade ${run}`);
  });
});

describe('roles and step-up', () => {
  it('a user of one company starts in it', async () => {
    const c = await signIn(adminA);
    const r = await c.req('GET', '/api/company');
    expect(r.status).toBe(200);
    expect(r.body.id).toBe(A.id);
  });

  it('a user of two companies must choose one, and gets that role there', async () => {
    const c = await signIn(twoCo);
    const r = await c.req('GET', '/api/company');
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ error: { code: 'COMPANY_NOT_SELECTED' } });
    await c.req('POST', '/api/me/company', { companyId: B.id });
    const me = await c.req('GET', '/api/me');
    expect(me.body).toMatchObject({ activeCompanyId: B.id, role: 'auditor' });
    expect(me.body.permissions).not.toContain('company.manage');
    expect((await c.req('PATCH', '/api/company', { city: 'Nope' })).status).toBe(403);
  });

  it('an encoder cannot change company settings or users', async () => {
    const c = await signIn(encoderA, A.id);
    expect((await c.req('PATCH', '/api/company', { city: 'Nope' })).status).toBe(403);
    expect((await c.req('GET', '/api/users')).status).toBe(403);
    expect(
      (
        await c.req('POST', '/api/users/invite', {
          email: `x-${run}@example.test`,
          name: 'X',
          role: 'client_admin',
        })
      ).status,
    ).toBe(403);
    expect((await c.req('GET', '/api/audit')).status).toBe(403);
  });

  it('an admin changes company settings, and the change is audited with who did it', async () => {
    const c = await signIn(adminA, A.id);
    const r = await c.req('PATCH', '/api/company', { tradeName: `A trade ${run}` });
    expect(r.status).toBe(200);
    const row = await prisma.company.findUniqueOrThrow({ where: { id: A.id } });
    expect(row.tradeName).toBe(`A trade ${run}`);
    expect(row.updatedBy).toBe(adminA.id);
    const log = await prisma.auditLog.findFirst({
      where: { companyId: A.id, action: 'company.update' },
      orderBy: { seq: 'desc' },
    });
    expect(log?.actorId).toBe(adminA.id);
  });

  it('unknown fields are refused', async () => {
    const c = await signIn(adminA, A.id);
    const r = await c.req('PATCH', '/api/company', { tin: '999999999' });
    expect(r.status).toBe(422);
  });

  it('changing a role needs a fresh step-up', async () => {
    const c = await signIn(adminA, A.id);
    const r1 = await c.req('PATCH', `/api/users/${encoderA.id}`, { role: 'accountant' });
    expect(r1.status).toBe(403);
    expect(r1.body).toMatchObject({ error: { code: 'AUTH_STEP_UP_REQUIRED' } });
    expect(
      (await c.req('POST', '/api/auth/step-up', { password: PASSWORD, code: await fresh(adminA) }))
        .status,
    ).toBe(204);
    const r2 = await c.req('PATCH', `/api/users/${encoderA.id}`, { role: 'accountant' });
    expect(r2.status).toBe(200);
    expect(r2.body).toMatchObject({ role: 'accountant' });
    // Put it back so other tests keep their assumptions.
    expect((await c.req('PATCH', `/api/users/${encoderA.id}`, { role: 'encoder' })).status).toBe(
      200,
    );
  });

  it('a used two-step code cannot be used again', async () => {
    const c = new Client();
    await c.req('POST', '/api/auth/login', { email: adminB.email, password: PASSWORD });
    const same = await fresh(adminB);
    expect((await c.req('POST', '/api/auth/mfa', { code: same })).status).toBe(200);
    const d = new Client();
    await d.req('POST', '/api/auth/login', { email: adminB.email, password: PASSWORD });
    expect((await d.req('POST', '/api/auth/mfa', { code: same })).status).toBe(401);
  });

  it('the last client admin cannot be demoted', async () => {
    const c = await signIn(adminB, B.id);
    await c.req('POST', '/api/auth/step-up', { password: PASSWORD, code: await fresh(adminB) });
    const r = await c.req('PATCH', `/api/users/${adminB.id}`, { role: 'accountant' });
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ error: { code: 'LAST_ADMIN' } });
  });
});

describe('audit chain', () => {
  it("verifies the company's chain", async () => {
    const c = await signIn(adminA, A.id);
    const r = await c.req('POST', '/api/audit/verify');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true });
    expect(Number(r.body.checked)).toBeGreaterThan(0);
  });
});

describe('master data: customers and products (Step 2)', () => {
  let a: Client;
  let b: Client;
  beforeAll(async () => {
    a = await signIn(adminA, A.id);
    b = await signIn(adminB, B.id);
  });

  const errorCode = (r: { body: Record<string, unknown> }) =>
    (r.body.error as { code?: string } | undefined)?.code;

  it('stores the TIN encrypted, masks it in lists and finds it by search', async () => {
    const digits = String(randomInt(100_000_000, 999_999_999));
    const dashed = `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`;
    const made = await a.req('POST', '/api/customers', {
      name: `Buyer ${run}`,
      tin: `${dashed}-00002`,
      category: 'business',
    });
    expect(made.status).toBe(201);
    expect(made.body.tin).toBe(dashed);
    expect(made.body.branchCode).toBe('00002');
    const id = made.body.id as string;

    const row = await prisma.customer.findUniqueOrThrow({ where: { id } });
    expect(Buffer.from(row.tinEnc!).toString('latin1')).not.toContain(digits);
    expect(row.tinBidx).toHaveLength(32);

    const list = await a.req('GET', '/api/customers?limit=200');
    expect(JSON.stringify(list.body)).not.toContain(dashed);
    expect(JSON.stringify(list.body)).toContain(`***-***-${digits.slice(6)}`);

    const found = await a.req('POST', '/api/customers/search', { tin: digits });
    expect((found.body.items as { id: string }[]).map((c) => c.id)).toEqual([id]);

    const audit = await prisma.auditLog.findMany({ where: { entityId: id } });
    const logged = JSON.stringify(audit.map((e) => [e.beforeJson, e.afterJson]));
    expect(logged).toContain('[encrypted]');
    expect(logged).not.toContain(digits);

    // Same TIN and branch: refused. Another branch of the same business: allowed.
    const again = { name: 'Again', tin: digits, category: 'business' };
    const dup = await a.req('POST', '/api/customers', { ...again, branchCode: '00002' });
    expect([dup.status, errorCode(dup)]).toEqual([409, 'CONFLICT']);
    expect((await a.req('POST', '/api/customers', again)).status).toBe(201);

    // A changed TIN without a branch code keeps the branch code on file.
    const next = String(randomInt(100_000_000, 999_999_999));
    const changed = await a.req('PATCH', `/api/customers/${id}`, { tin: next });
    expect(changed.status).toBe(200);
    expect(changed.body.branchCode).toBe('00002');
  });

  it('keeps customers and products inside their company', async () => {
    const digits = String(randomInt(100_000_000, 999_999_999));
    const c = await a.req('POST', '/api/customers', {
      name: 'Only A',
      tin: digits,
      category: 'individual',
    });
    const p = await a.req('POST', '/api/products', product('ONLY-A'));
    expect([c.status, p.status]).toEqual([201, 201]);
    const cid = c.body.id as string;
    const pid = p.body.id as string;

    expect((await b.req('GET', `/api/customers/${cid}`)).status).toBe(404);
    expect((await b.req('PATCH', `/api/customers/${cid}`, { name: 'Taken' })).status).toBe(404);
    expect((await b.req('GET', `/api/products/${pid}`)).status).toBe(404);
    expect((await b.req('POST', '/api/customers/search', { tin: digits })).body.items).toEqual([]);
    // The same TIN and product code are free in another company.
    const own = { name: 'Also B', tin: digits, category: 'individual' };
    expect((await b.req('POST', '/api/customers', own)).status).toBe(201);
    expect((await b.req('POST', '/api/products', product('ONLY-A'))).status).toBe(201);
    const preview = await b.req('POST', '/api/tax/preview', {
      lines: [{ productId: pid, qty: '1' }],
    });
    expect(preview.status).toBe(404);
  });

  it('checks product input', async () => {
    const made = await a.req('POST', '/api/products', product('P-1'));
    expect(made.status).toBe(201);
    expect(made.body.unitPrice).toBe('112');
    const dup = await a.req('POST', '/api/products', product('P-1'));
    expect([dup.status, errorCode(dup)]).toEqual([409, 'CONFLICT']);
    for (const bad of [
      { unitPrice: '-1' },
      { unitPrice: '1.00001' },
      { discountFlags: ['free_for_all'] },
      { taxType: 'NONE' },
    ]) {
      const r = await a.req('POST', '/api/products', { ...product('P-2'), ...bad });
      expect([r.status, errorCode(r)]).toEqual([422, 'VALIDATION_FAILED']);
    }
  });
});

describe('tax rules and preview (Step 2)', () => {
  let a: Client;
  let b: Client;
  beforeAll(async () => {
    a = await signIn(adminA, A.id);
    b = await signIn(adminB, B.id);
  });

  const claim = {
    lines: [
      {
        qty: '1',
        unitPrice: '112',
        priceIncludesVat: true,
        taxType: 'VATABLE',
        flags: ['sc_pwd_general'],
      },
    ],
    claims: [{ category: 'SC', lineNos: [1] }],
  };

  it('applies a discount only after the company approves the rule', async () => {
    const before = await a.req('POST', '/api/tax/preview', claim);
    expect(before.status).toBe(200);
    expect(before.body.vatRate).toBe('0.12');
    expect(before.body.totals).toMatchObject({ totalDue: '112.00', vatAmount: '12.00' });

    type Rule = { id: string; category: string; system: boolean; active: boolean };
    const rules = (await a.req('GET', '/api/tax/discount-rules')).body as unknown as Rule[];
    const sc = rules.find((r) => r.system && r.category === 'SC')!;
    expect(sc.active).toBe(false);
    const ok = await a.req('POST', `/api/tax/discount-rules/${sc.id}/approve`, {});
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ system: false, active: true, category: 'SC' });
    expect((await a.req('POST', `/api/tax/discount-rules/${sc.id}/approve`, {})).status).toBe(409);

    // VAT-exempt sale of 100.00, then 20% off.
    const after = await a.req('POST', '/api/tax/preview', claim);
    expect(after.body.totals).toMatchObject({ totalDue: '80.00', vatAmount: '0.00' });
    // The other company has approved nothing.
    const other = await b.req('POST', '/api/tax/preview', claim);
    expect(other.body.totals).toMatchObject({ totalDue: '112.00' });
  });

  it('accepts new VAT rates only from today on, per company', async () => {
    const past = await a.req('POST', '/api/tax/rates', {
      vatRate: '0.10',
      effectiveFrom: '2020-01-01',
    });
    expect(past.status).toBe(422);
    const next = await a.req('POST', '/api/tax/rates', {
      vatRate: '0.10',
      effectiveFrom: '2099-01-01',
    });
    expect(next.status).toBe(201);
    const later = await a.req('POST', '/api/tax/preview', { ...claim, date: '2099-06-01' });
    expect(later.body.vatRate).toBe('0.1');
    const mine = await b.req('GET', '/api/tax/rates');
    expect(JSON.stringify(mine.body.items)).not.toContain('2099-01-01');
  });
});

function product(code: string) {
  return {
    code,
    description: `Item ${code}`,
    unit: 'pc',
    unitPrice: '112.0000',
    priceIncludesVat: true,
    taxType: 'VATABLE',
    discountFlags: ['sc_pwd_general'],
  };
}

/**
 * Route × role (Step 1 test, SEC-AZ-1): every permission route is called by every company role,
 * and the guard's answer must match the matrix in packages/shared. Requests carry a body the
 * validators refuse and IDs that do not exist, so allowed calls stop at validation or "not
 * found" and change nothing.
 */
describe('route × role matrix', () => {
  const routes = listRoutes().filter((r) => r.access?.kind === 'permission');
  const companyRoles = ROLES.filter((r) => r.scope === 'company');
  const clients = new Map<string, Client>();

  beforeAll(async () => {
    for (const role of companyRoles) {
      const u = await makeUser(`matrix-${role.code}`, [{ companyId: A.id, role: role.code }]);
      clients.set(role.code, await signIn(u, A.id));
    }
  });

  it('covers every company role and permission route', () => {
    expect(companyRoles.map((r) => r.code).sort()).toEqual([
      'accountant',
      'auditor',
      'client_admin',
      'encoder',
    ]);
    expect(routes.length).toBeGreaterThan(10);
  });

  for (const role of ['client_admin', 'encoder', 'accountant', 'auditor']) {
    it(`${role}: allowed exactly where the matrix says`, async () => {
      const def = companyRoles.find((r) => r.code === role)!;
      const allowed = new Set<Permission>(def.permissions);
      const c = clients.get(role)!;
      const wrong: string[] = [];
      for (const r of routes) {
        if (r.access?.kind !== 'permission') continue;
        const path = r.path.replace(/:[a-zA-Z]+/g, uuidv7());
        const res = await c.req(r.method, path, r.method === 'GET' ? undefined : { __probe: true });
        const denied =
          res.status === 403 &&
          (res.body.error as { code?: string } | undefined)?.code === 'PERMISSION_DENIED';
        const should = allowed.has(r.access.permission);
        if (denied === should)
          wrong.push(
            `${r.method} ${r.path} → ${res.status} (expected ${should ? 'allowed' : 'denied'})`,
          );
      }
      expect(wrong).toEqual([]);
    });
  }
});

describe('user life cycle', () => {
  it('deactivate ends access to the company; reactivate restores it', async () => {
    const u = await makeUser('cycle', [{ companyId: A.id, role: 'accountant' }]);
    const userSession = await signIn(u, A.id);
    expect((await userSession.req('GET', '/api/company')).status).toBe(200);

    const admin = await signIn(adminA, A.id);
    expect((await admin.req('POST', `/api/users/${u.id}/deactivate`)).status).toBe(204);
    expect((await userSession.req('GET', '/api/company')).status).toBe(401);
    const again = await signIn(u);
    expect((await again.req('GET', '/api/company')).status).toBe(409);
    expect((await again.req('POST', '/api/me/company', { companyId: A.id })).status).toBe(404);

    expect((await admin.req('POST', `/api/users/${u.id}/reactivate`)).status).toBe(204);
    expect((await (await signIn(u, A.id)).req('GET', '/api/company')).status).toBe(200);
    const log = await prisma.auditLog.findMany({
      where: {
        companyId: A.id,
        entityId: u.id,
        action: { in: ['user.deactivate', 'user.reactivate'] },
      },
    });
    expect(log.map((l) => l.action).sort()).toEqual(['user.deactivate', 'user.reactivate']);
  });

  it('reset-mfa needs step-up, ends sessions and makes the user set up again', async () => {
    const u = await makeUser('lost-phone', [{ companyId: A.id, role: 'encoder' }]);
    const userSession = await signIn(u, A.id);
    const admin = await signIn(adminA, A.id);
    const r1 = await admin.req('POST', `/api/users/${u.id}/reset-mfa`);
    expect(r1.body).toMatchObject({ error: { code: 'AUTH_STEP_UP_REQUIRED' } });
    await admin.req('POST', '/api/auth/step-up', { password: PASSWORD, code: await fresh(adminA) });
    expect((await admin.req('POST', `/api/users/${u.id}/reset-mfa`)).status).toBe(204);

    expect((await userSession.req('GET', '/api/me')).status).toBe(401);
    const c = new Client();
    const login = await c.req('POST', '/api/auth/login', { email: u.email, password: PASSWORD });
    expect(login.body).toMatchObject({ mfaEnrolRequired: true });
    expect((await c.req('POST', '/api/auth/mfa', { code: await code(u) })).status).toBe(401);
    expect(mailer.sent.some((m) => m.to === u.email && m.subject.includes('reset'))).toBe(true);
  });

  it('reset-mfa is refused for someone who also uses another company', async () => {
    const admin = await signIn(adminA, A.id);
    await admin.req('POST', '/api/auth/step-up', { password: PASSWORD, code: await fresh(adminA) });
    const r = await admin.req('POST', `/api/users/${twoCo.id}/reset-mfa`);
    expect(r.status).toBe(409);
    const row = await prisma.user.findUniqueOrThrow({ where: { id: twoCo.id } });
    expect(row.mfaEnabledAt).not.toBeNull();
  });

  it('the roles endpoint shows the matrix read-only', async () => {
    const c = await signIn(adminA, A.id);
    const r = await c.req('GET', '/api/roles');
    expect(r.status).toBe(200);
    const roles = r.body.roles as { code: string; permissions: string[] }[];
    expect(roles.map((x) => x.code).sort()).toEqual([
      'accountant',
      'auditor',
      'client_admin',
      'encoder',
    ]);
    expect(roles.find((x) => x.code === 'encoder')?.permissions).not.toContain('user.manage');
  });
});
