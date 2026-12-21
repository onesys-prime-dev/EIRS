/**
 * Sign-ins, failed sign-ins, locks and sign-outs are visible to the administrator of each company
 * the account belongs to, and to nobody else (specifications 9.5). All data is made up.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { verifyChain } from '@eirs/db';
import {
  Client,
  makeCompany,
  makeUser,
  prisma,
  signIn,
  startApp,
  stopApp,
  type TestCompany,
  type TestUser,
} from './testing/harness.js';

let A: TestCompany;
let B: TestCompany;
let adminA: Client;
let adminB: Client;
let encoder: TestUser;
let both: TestUser;

interface Item {
  actorName: string;
  entityId: string;
  after: unknown;
}
const events = async (c: Client, action: string, userId: string) =>
  (
    (await c.req('GET', `/api/audit?action=${action}&limit=100`)).body as unknown as {
      items: Item[];
    }
  ).items.filter((i) => i.entityId === userId);

const wrong = (email: string) =>
  new Client().req('POST', '/api/auth/login', { email, password: 'not-the-password-123' });

beforeAll(async () => {
  await startApp({ lockoutAttempts: 3 });
  A = await makeCompany('acct-A');
  B = await makeCompany('acct-B');
  const a = await makeUser('acct-adminA', [{ companyId: A.id, role: 'client_admin' }]);
  const b = await makeUser('acct-adminB', [{ companyId: B.id, role: 'client_admin' }]);
  encoder = await makeUser('acct-encoder', [{ companyId: A.id, role: 'encoder' }]);
  both = await makeUser('acct-both', [
    { companyId: A.id, role: 'accountant' },
    { companyId: B.id, role: 'accountant' },
  ]);
  adminA = await signIn(a, A.id);
  adminB = await signIn(b, B.id);
}, 60_000);

afterAll(stopApp);

describe('account events on the audit trail (D-002)', () => {
  it('shows sign-in and sign-out, under the name of the person', async () => {
    const c = await signIn(encoder, A.id);
    expect((await c.req('POST', '/api/auth/logout')).status).toBe(204);
    for (const action of ['auth.password_ok', 'auth.login', 'auth.logout']) {
      const rows = await events(adminA, action, encoder.id);
      expect(rows.length, action).toBeGreaterThan(0);
      expect(rows[0]!.actorName).toContain(encoder.email);
    }
    // Another company sees none of it.
    expect(await events(adminB, 'auth.login', encoder.id)).toEqual([]);
  });

  it('shows failed sign-ins and the lock', async () => {
    expect((await wrong(encoder.email)).status).toBeGreaterThanOrEqual(400);
    await wrong(encoder.email);
    await wrong(encoder.email);
    expect(await events(adminA, 'auth.login_failed', encoder.id)).toHaveLength(2);
    expect(await events(adminA, 'auth.locked', encoder.id)).toHaveLength(1);
    expect(await events(adminB, 'auth.locked', encoder.id)).toEqual([]);
  });

  it('shows the events of a person who works for two companies in both', async () => {
    await signIn(both, A.id);
    for (const admin of [adminA, adminB]) {
      expect((await events(admin, 'auth.login', both.id)).length).toBeGreaterThan(0);
    }
    expect((await verifyChain(prisma, A.id)).ok).toBe(true);
    expect((await verifyChain(prisma, B.id)).ok).toBe(true);
  });

  it('keeps an unknown email off every company trail, and off no longer active members', async () => {
    const email = `nobody-${Date.now()}@example.test`;
    await wrong(email);
    const rows = await prisma.auditLog.findMany({
      where: { action: 'auth.login_failed', companyId: { in: [A.id, B.id] } },
    });
    expect(JSON.stringify(rows.map((r) => r.afterJson))).not.toContain(email);

    await prisma.userMembership.updateMany({
      where: { userId: both.id, companyId: B.id },
      data: { status: 'deactivated' },
    });
    const before = (await events(adminB, 'auth.login', both.id)).length;
    await signIn(both, A.id);
    expect((await events(adminB, 'auth.login', both.id)).length).toBe(before);
  });
});
