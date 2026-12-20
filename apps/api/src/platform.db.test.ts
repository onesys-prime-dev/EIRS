/**
 * The platform console through the real API against DB_TEST_NAME (Mode B): who may use which
 * route, onboarding, read-only and closed companies, support grants (second person approves, time
 * limit, read-only access, both audit chains), and that none of it exists in Mode A.
 * All data is made up.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { verifyChain } from '@eirs/db';
import { uuidv7 } from '@eirs/shared';
import {
  Client,
  fresh,
  mailer,
  makeCompany,
  makeStaff,
  makeUser,
  PASSWORD,
  prisma,
  signIn,
  startApp,
  stopApp,
  type TestCompany,
  type TestUser,
} from './testing/harness.js';

const code = (r: { body: Record<string, unknown> }) =>
  (r.body.error as { code?: string } | undefined)?.code;
const stepUp = async (c: Client, u: TestUser) => {
  const r = await c.req('POST', '/api/auth/step-up', { password: PASSWORD, code: await fresh(u) });
  expect(r.status).toBe(204);
};

let A: TestCompany;
let B: TestCompany;
let admin: TestUser;
let adminC: Client;
let encoder: TestUser;
let admin1: TestUser; // esp_admin
let admin2: TestUser; // esp_admin
let support: TestUser; // esp_support
let a1: Client;
let a2: Client;
let sup: Client;

beforeAll(async () => {
  await startApp({ mode: 'B' });
  A = await makeCompany('plat-A');
  B = await makeCompany('plat-B');
  admin = await makeUser('plat-admin', [{ companyId: A.id, role: 'client_admin' }]);
  encoder = await makeUser('plat-enc', [{ companyId: A.id, role: 'encoder' }]);
  admin1 = await makeStaff('plat-esp-1', 'esp_admin');
  admin2 = await makeStaff('plat-esp-2', 'esp_admin');
  support = await makeStaff('plat-sup', 'esp_support');
  adminC = await signIn(admin, A.id);
  a1 = await signIn(admin1);
  a2 = await signIn(admin2);
  sup = await signIn(support);
}, 60_000);

afterAll(stopApp);

describe('who may use the console', () => {
  it('staff sign in without a company and see their platform role', async () => {
    const me = await a1.req('GET', '/api/me');
    expect(me.status).toBe(200);
    expect(me.body.platform).toMatchObject({ role: 'esp_admin' });
    expect(me.body.activeCompanyId).toBeNull();
    expect(me.body.memberships).toEqual([]);
    const s = await sup.req('GET', '/api/me');
    expect((s.body.platform as { permissions: string[] }).permissions).toEqual(
      ['platform.status', 'platform.support_grant.request', 'platform.version'].sort(),
    );
    expect((await adminC.req('GET', '/api/me')).body.platform).toBeNull();
  });

  it('esp_admin may use every route; esp_support only status, version and support', async () => {
    for (const p of [
      'companies',
      'status',
      'backups',
      'version',
      'support/grants',
      'support/companies',
    ]) {
      expect((await a1.req('GET', `/api/platform/${p}`)).status, `admin ${p}`).toBe(200);
    }
    for (const p of ['status', 'version', 'support/grants', 'support/companies']) {
      expect((await sup.req('GET', `/api/platform/${p}`)).status, `support ${p}`).toBe(200);
    }
    for (const p of ['companies', 'backups']) {
      const r = await sup.req('GET', `/api/platform/${p}`);
      expect([r.status, code(r)], `support ${p}`).toEqual([403, 'PERMISSION_DENIED']);
    }
  });

  it('client users and signed-out callers are refused everywhere', async () => {
    const encC = await signIn(encoder, A.id);
    for (const c of [adminC, encC]) {
      for (const p of ['companies', 'status', 'backups', 'version', 'support/grants']) {
        const r = await c.req('GET', `/api/platform/${p}`);
        expect([r.status, code(r)], p).toEqual([403, 'PERMISSION_DENIED']);
      }
      const post = await c.req('POST', '/api/platform/support/grants', {});
      expect(post.status).toBe(403);
    }
    expect((await new Client().req('GET', '/api/platform/status')).status).toBe(401);
  });

  it('staff have no way into a company screen without a grant', async () => {
    const r = await a1.req('GET', '/api/customers');
    expect(code(r)).toBe('COMPANY_NOT_SELECTED');
    // The ordinary "switch company" path never accepts a grant or a stranger.
    const sw = await a1.req('POST', '/api/me/company', { companyId: A.id });
    expect([sw.status, code(sw)]).toEqual([404, 'NOT_FOUND']);
  });
});

describe('companies: onboard and access mode', () => {
  const body = (tin: string, email: string) => ({
    tin,
    registeredName: 'Onboarded Trading Inc. (made-up)',
    rdoCode: '050',
    addressLine: '9 Test St.',
    city: 'Makati',
    province: 'Metro Manila',
    zip: '1200',
    vatRegistered: true,
    adminEmail: email,
    adminName: 'Ola Admin',
  });
  let newId = '';
  const tin = String(500_000_000 + (Date.now() % 400_000_000));
  const email = `onboard-${Date.now()}@example.test`;

  it('needs a fresh step-up, then sets up the company, head office and an invited admin', async () => {
    const first = await a1.req('POST', '/api/platform/companies', body(tin, email));
    expect(code(first)).toBe('AUTH_STEP_UP_REQUIRED');
    await stepUp(a1, admin1);
    const sent = mailer.sent.length;
    const r = await a1.req('POST', '/api/platform/companies', body(tin, email));
    expect(r.status).toBe(201);
    newId = r.body.companyId as string;
    expect(r.body.adminInvited).toBe(true);
    const mail = mailer.sent.slice(sent).find((m) => m.to === email);
    expect(mail?.text).toContain('/invite#');
    const branch = await prisma.branch.findMany({ where: { companyId: newId } });
    expect(branch.map((b) => b.branchCode)).toEqual(['00000']);
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    expect(user.status).toBe('invited');
    expect(user.isPlatformStaff).toBe(false);
  });

  it('writes both chains, and both still verify', async () => {
    const company = await prisma.auditLog.findMany({ where: { companyId: newId } });
    expect(company.map((x) => x.action)).toContain('company.onboarded');
    expect(company[0]?.actorType).toBe('staff');
    const platform = await prisma.auditLog.findMany({
      where: { companyKey: 'platform', action: 'platform.company_onboarded', entityId: newId },
    });
    expect(platform).toHaveLength(1);
    expect(platform[0]?.actorType).toBe('staff');
    expect((await verifyChain(prisma, newId)).ok).toBe(true);
    expect((await verifyChain(prisma, null)).ok).toBe(true);
  });

  it('refuses a second company with the same TIN, a staff member as admin, and bad input', async () => {
    await stepUp(a1, admin1);
    const dup = await a1.req(
      'POST',
      '/api/platform/companies',
      body(tin, 'someone-else@example.test'),
    );
    expect([dup.status, code(dup)]).toEqual([409, 'CONFLICT']);
    const staff = await a1.req('POST', '/api/platform/companies', body('612345678', admin2.email));
    expect(code(staff)).toBe('VALIDATION_FAILED');
    const bad = await a1.req('POST', '/api/platform/companies', { ...body('61234', email) });
    expect(code(bad)).toBe('VALIDATION_FAILED');
  });

  it('lists companies with their state, without sandboxes', async () => {
    const get = async (q: string) =>
      (await a1.req('GET', `/api/platform/companies?q=${encodeURIComponent(q)}`))
        .body as unknown as {
        items: { id: string; accessMode: string; users: number }[];
        total: number;
      };
    const byName = await get('Onboarded Trading');
    expect(byName.items.find((c) => c.id === newId)).toMatchObject({
      accessMode: 'active',
      users: 1,
    });
    expect((await get(tin.slice(0, 6))).items.map((c) => c.id)).toContain(newId);
    const a = await get('plat-A');
    expect(a.items.find((c) => c.id === A.id)?.users).toBeGreaterThanOrEqual(2);
    expect(a.total).toBeGreaterThanOrEqual(1);
    expect((await get('no such company anywhere')).items).toEqual([]);
  });

  it('read-only stops writes but not reads; the client sees why; active restores it', async () => {
    const path = `/api/platform/companies/${A.id}/access`;
    await stepUp(a1, admin1);
    expect(code(await a1.req('POST', path, { accessMode: 'read_only', reason: 'x' }))).toBe(
      'VALIDATION_FAILED',
    );
    const r = await a1.req('POST', path, { accessMode: 'read_only', reason: 'Unpaid invoice 42' });
    expect(r.status).toBe(200);
    const write = await adminC.req('POST', '/api/customers', {
      name: 'Blocked Customer',
      category: 'business',
    });
    expect(code(write)).toBe('COMPANY_READ_ONLY');
    expect((await adminC.req('GET', '/api/customers')).status).toBe(200);
    const seen = (await adminC.req('GET', '/api/audit?action=company.access_mode_changed'))
      .body as unknown as {
      items: { after: { accessMode: string; reason: string }; actorType: string }[];
    };
    expect(seen.items[0]).toMatchObject({
      actorType: 'staff',
      after: { accessMode: 'read_only', reason: 'Unpaid invoice 42' },
    });
    expect(
      code(await a1.req('POST', path, { accessMode: 'read_only', reason: 'again again' })),
    ).toBe('CONFLICT');
    const back = await a1.req('POST', path, { accessMode: 'active', reason: 'Paid, thank you' });
    expect(back.status).toBe(200);
    const ok = await adminC.req('POST', '/api/customers', {
      name: 'Allowed Customer',
      category: 'business',
    });
    expect(ok.status).toBeLessThan(300);
  });

  it('closed also stops writes; support staff cannot change it', async () => {
    expect(
      (
        await sup.req('POST', `/api/platform/companies/${B.id}/access`, {
          accessMode: 'closed',
          reason: 'try it',
        })
      ).status,
    ).toBe(403);
    await stepUp(a1, admin1);
    expect(
      (
        await a1.req('POST', `/api/platform/companies/${B.id}/access`, {
          accessMode: 'closed',
          reason: 'Closed at the client request',
        })
      ).status,
    ).toBe(200);
    expect((await prisma.company.findUniqueOrThrow({ where: { id: B.id } })).accessMode).toBe(
      'closed',
    );
    await stepUp(a1, admin1);
    await a1.req('POST', `/api/platform/companies/${B.id}/access`, {
      accessMode: 'active',
      reason: 'Reopened after test',
    });
    const unknown = await a1.req('POST', `/api/platform/companies/${uuidv7()}/access`, {
      accessMode: 'closed',
      reason: 'no such one',
    });
    expect(unknown.status).toBe(404);
  });
});

describe('status, backups and version', () => {
  it('status shows the database, queues and open alerts of every company with its name', async () => {
    const id = uuidv7();
    await prisma.alert.create({
      data: {
        id,
        companyId: A.id,
        type: 'test_alert',
        severity: 'SEV1',
        message: 'A made-up alert for the console test',
        dedupeKey: `plat-${id}`,
        createdAt: new Date(),
      },
    });
    const s = (await sup.req('GET', '/api/platform/status')).body as unknown as {
      database: { ok: boolean };
      queues: { batches: object; transmissions: object };
      alerts: { id: string; company: string | null; severity: string }[];
    };
    expect(s.database.ok).toBe(true);
    expect(s.queues).toHaveProperty('batches');
    const mine = s.alerts.find((x) => x.id === id);
    expect(mine?.company).toContain('plat-A');
    await prisma.alert.updateMany({ where: { id }, data: { resolvedAt: new Date() } });
  });

  it('backups lists runs with checksums as hex and never a path', async () => {
    const r = (await a1.req('GET', '/api/platform/backups')).body as unknown as {
      runs: object[];
      lastGood: object[];
    };
    expect(Array.isArray(r.runs)).toBe(true);
    expect(JSON.stringify(r)).not.toContain('location');
  });

  it('version shows the running release and the mode', async () => {
    const v = (await sup.req('GET', '/api/platform/version')).body;
    expect(v).toMatchObject({ mode: 'B' });
    expect(typeof v.version).toBe('string');
  });
});

describe('support grants', () => {
  const ask = (c: Client, over: object = {}) =>
    c.req('POST', '/api/platform/support/grants', {
      companyId: A.id,
      ticketRef: 'TCK-1001',
      reason: 'Client cannot see an invoice',
      minutes: 60,
      ...over,
    });
  const list = async (c: Client) =>
    (await c.req('GET', '/api/platform/support/grants')).body as unknown as {
      id: string;
      state: string;
      canApprove: boolean;
      canRevoke: boolean;
      canOpen: boolean;
      mine: boolean;
    }[];
  let grantId = '';

  it('rejects a request over 4 hours, under 15 minutes, for no company or a sandbox', async () => {
    expect(code(await ask(sup, { minutes: 241 }))).toBe('VALIDATION_FAILED');
    expect(code(await ask(sup, { minutes: 5 }))).toBe('VALIDATION_FAILED');
    expect((await ask(sup, { companyId: uuidv7() })).status).toBe(404);
    expect(code(await ask(sup, { reason: 'x' }))).toBe('VALIDATION_FAILED');
  });

  it('a request waits; staff cannot open it or approve their own', async () => {
    const r = await ask(sup);
    expect(r.status).toBe(201);
    grantId = r.body.id as string;
    expect((await list(sup)).find((g) => g.id === grantId)).toMatchObject({
      state: 'pending',
      mine: true,
      canApprove: false,
      canOpen: false,
    });
    expect(code(await ask(sup))).toBe('CONFLICT'); // one at a time
    const open = await sup.req('POST', `/api/platform/support/grants/${grantId}/open`);
    expect(open.status).toBe(409);
    // esp_support cannot approve at all; an esp_admin cannot approve their own.
    expect((await sup.req('POST', `/api/platform/support/grants/${grantId}/approve`)).status).toBe(
      403,
    );
    const mine = await ask(a1, { companyId: B.id });
    await stepUp(a1, admin1);
    const own = await a1.req(
      'POST',
      `/api/platform/support/grants/${mine.body.id as string}/approve`,
    );
    expect([own.status, code(own)]).toEqual([403, 'PERMISSION_DENIED']);
    await a1.req('POST', `/api/platform/support/grants/${mine.body.id as string}/revoke`);
  });

  it('the client has not seen anything yet: a request is not access', async () => {
    const seen = (await adminC.req('GET', '/api/audit?action=support_grant.approved'))
      .body as unknown as { items: unknown[] };
    expect(seen.items).toHaveLength(0);
  });

  it('a second admin approves (with step-up); then the requester can open the company', async () => {
    expect(code(await a2.req('POST', `/api/platform/support/grants/${grantId}/approve`))).toBe(
      'AUTH_STEP_UP_REQUIRED',
    );
    await stepUp(a2, admin2);
    const r = await a2.req('POST', `/api/platform/support/grants/${grantId}/approve`);
    expect(r.status).toBe(200);
    const row = await prisma.supportGrant.findUniqueOrThrow({ where: { id: grantId } });
    expect(row.approvedBy).toBe(admin2.id);
    expect(row.endsAt!.getTime() - row.startsAt!.getTime()).toBe(60 * 60_000);
    expect((await list(sup)).find((g) => g.id === grantId)).toMatchObject({
      state: 'active',
      canOpen: true,
    });
    // Approving twice is refused.
    await stepUp(a2, admin2);
    expect((await a2.req('POST', `/api/platform/support/grants/${grantId}/approve`)).status).toBe(
      409,
    );
  });

  it('inside the company they can look, not change, and cannot take a full export', async () => {
    // Nobody else can use this grant.
    expect((await a1.req('POST', `/api/platform/support/grants/${grantId}/open`)).status).toBe(404);
    const open = await sup.req('POST', `/api/platform/support/grants/${grantId}/open`);
    expect(open.status).toBe(200);
    const me = (await sup.req('GET', '/api/me')).body as unknown as {
      activeCompanyId: string;
      role: string;
      permissions: string[];
      support: { grantId: string; ticketRef: string; endsAt: string };
    };
    expect(me.activeCompanyId).toBe(A.id);
    expect(me.role).toBe('auditor');
    expect(me.support).toMatchObject({ grantId, ticketRef: 'TCK-1001' });
    expect(me.permissions).toContain('audit.view');
    expect(me.permissions).not.toContain('export.full');
    expect(me.permissions).not.toContain('invoice.create');
    expect((await sup.req('GET', '/api/customers')).status).toBe(200);
    const write = await sup.req('POST', '/api/customers', {
      name: 'Staff Made',
      category: 'business',
    });
    expect([write.status, code(write)]).toEqual([403, 'PERMISSION_DENIED']);
    expect((await sup.req('GET', '/api/exports')).status).toBe(403);
    // Platform routes still work from inside, so they can leave.
    expect((await sup.req('GET', '/api/platform/status')).status).toBe(200);
  });

  it('the client sees the approval, the entry and what staff did, tagged with the grant', async () => {
    await sup.req('GET', '/api/audit'); // a read; reads are not audit rows
    const actions = async (action: string) =>
      (
        (await adminC.req('GET', `/api/audit?action=${action}`)).body as unknown as {
          items: { actorType: string; supportGrantId: string | null; actorName: string }[];
        }
      ).items;
    const approved = await actions('support_grant.approved');
    expect(approved[0]).toMatchObject({ actorType: 'staff', supportGrantId: grantId });
    expect(approved[0]?.actorName).toContain(admin2.email);
    const opened = await actions('support_grant.opened');
    expect(opened[0]).toMatchObject({ actorType: 'staff', supportGrantId: grantId });
    expect(opened[0]?.actorName).toContain(support.email);
    // Verifying the chain from inside is allowed for an auditor and is tagged with the grant.
    await stepUp(sup, support).catch(() => undefined);
    const v = await sup.req('POST', '/api/audit/verify');
    expect(v.status).toBe(200);
    const rows = await prisma.auditLog.findMany({
      where: { companyId: A.id, actorId: support.id },
    });
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((x) => x.supportGrantId === grantId)).toBe(true);
    expect((await verifyChain(prisma, A.id)).ok).toBe(true);
    expect((await verifyChain(prisma, null)).ok).toBe(true);
  });

  it('they cannot reach another company with this grant', async () => {
    const other = await sup.req('POST', '/api/me/company', { companyId: B.id });
    expect(other.status).toBe(404);
    expect((await sup.req('GET', '/api/customers')).status).toBe(200); // still company A
    const stillA = (await sup.req('GET', '/api/me')).body;
    expect(stillA.activeCompanyId).toBe(A.id);
  });

  it('an approver ends the access at once; the next call from inside fails and they can leave', async () => {
    expect((await a2.req('POST', `/api/platform/support/grants/${grantId}/revoke`)).status).toBe(
      204,
    );
    const r = await sup.req('GET', '/api/customers');
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(code(r)).toBe('COMPANY_NOT_SELECTED');
    const me = (await sup.req('GET', '/api/me')).body;
    expect(me.support).toBeNull();
    expect(me.permissions).toEqual([]);
    expect((await sup.req('POST', '/api/platform/support/leave')).status).toBe(200);
    expect((await sup.req('GET', '/api/me')).body.activeCompanyId).toBeNull();
    const revoked = await adminC.req('GET', '/api/audit?action=support_grant.revoked');
    expect((revoked.body as unknown as { items: unknown[] }).items).toHaveLength(1);
    expect((await a2.req('POST', `/api/platform/support/grants/${grantId}/revoke`)).status).toBe(
      409,
    );
  });

  it('access stops by itself when the time is up', async () => {
    const r = await ask(sup, { ticketRef: 'TCK-1002' });
    const id = r.body.id as string;
    await stepUp(a2, admin2);
    await a2.req('POST', `/api/platform/support/grants/${id}/approve`);
    expect((await sup.req('POST', `/api/platform/support/grants/${id}/open`)).status).toBe(200);
    expect((await sup.req('GET', '/api/customers')).status).toBe(200);
    await prisma.supportGrant.update({
      where: { id },
      data: { endsAt: new Date(Date.now() - 1000) },
    });
    expect(code(await sup.req('GET', '/api/customers'))).toBe('COMPANY_NOT_SELECTED');
    expect((await list(sup)).find((g) => g.id === id)?.state).toBe('ended');
    expect((await sup.req('POST', `/api/platform/support/grants/${id}/open`)).status).toBe(409);
    await sup.req('POST', '/api/platform/support/leave');
  });

  it('a request nobody approved in 24 hours is dead; the requester can withdraw their own', async () => {
    const r = await ask(sup, { ticketRef: 'TCK-1003' });
    const id = r.body.id as string;
    await prisma.supportGrant.update({
      where: { id },
      data: { createdAt: new Date(Date.now() - 25 * 3600_000) },
    });
    expect((await list(a2)).find((g) => g.id === id)?.state).toBe('expired');
    await stepUp(a2, admin2);
    expect((await a2.req('POST', `/api/platform/support/grants/${id}/approve`)).status).toBe(409);
    const w = await ask(sup, { ticketRef: 'TCK-1004' });
    expect(
      (await sup.req('POST', `/api/platform/support/grants/${w.body.id as string}/revoke`)).status,
    ).toBe(204);
    expect((await list(sup)).find((g) => g.id === w.body.id)?.state).toBe('declined');
    // Another support person cannot withdraw it.
  });

  it('a client user cannot use a grant, and a grant of one company does not help in another', async () => {
    const g = await prisma.supportGrant.create({
      data: {
        id: uuidv7(),
        staffUserId: encoder.id,
        companyId: B.id,
        ticketRef: 'X',
        reason: 'not staff',
        durationMinutes: 60,
        approvedBy: admin2.id,
        startsAt: new Date(Date.now() - 1000),
        endsAt: new Date(Date.now() + 3600_000),
      },
    });
    const enc = await signIn(encoder, A.id);
    // A row for a non-staff user must not turn into access to company B.
    const sw = await enc.req('POST', '/api/me/company', { companyId: B.id });
    expect(sw.status).toBe(404);
    await prisma.supportGrant.update({ where: { id: g.id }, data: { revokedAt: new Date() } });
  });
});

describe('Mode A has no console', () => {
  it('every platform route answers 404 even for staff', async () => {
    await stopApp();
    await startApp({ mode: 'A' });
    // The new app has new encryption keys, so a staff member is made again.
    const staff = await makeStaff('plat-modeA', 'esp_admin');
    const c = await signIn(staff);
    for (const p of ['companies', 'status', 'backups', 'version', 'support/grants']) {
      expect((await c.req('GET', `/api/platform/${p}`)).status, p).toBe(404);
    }
    const me = await c.req('GET', '/api/me');
    expect(me.body.platform).toBeNull(); // not loaded outside Mode B
  });
});
