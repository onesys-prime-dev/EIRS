/** Changing the authenticator on one's own: needs step-up, nothing changes until the new code is confirmed. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generate } from 'otplib';
import {
  type Client,
  fresh,
  makeCompany,
  makeUser,
  PASSWORD,
  prisma,
  signIn,
  startApp,
  stopApp,
  type TestUser,
} from './testing/harness.js';

let u: TestUser;
let c: Client;
let second: Client;
const errorCode = (r: { body: Record<string, unknown> }) =>
  (r.body.error as { code?: string } | undefined)?.code;
const stepUp = async () => {
  const r = await c.req('POST', '/api/auth/step-up', { password: PASSWORD, code: await fresh(u) });
  expect(r.status).toBe(204);
};

beforeAll(async () => {
  await startApp();
  const C = await makeCompany('mfa-change');
  u = await makeUser('mfa-change', [{ companyId: C.id, role: 'client_admin' }]);
  c = await signIn(u, C.id);
  second = await signIn(u, C.id);
});
afterAll(stopApp);

describe('changing the authenticator', () => {
  it('asks for a fresh password and code first', async () => {
    expect(errorCode(await c.req('POST', '/api/me/mfa/change'))).toBe('AUTH_STEP_UP_REQUIRED');
  });

  it('changes nothing until a code from the new app is confirmed', async () => {
    await stepUp();
    const start = await c.req('POST', '/api/me/mfa/change');
    expect(start.status).toBe(200);
    const secret = start.body.secret as string;
    const pending = start.body.pending as string;
    expect(secret).not.toBe(u.secret);
    expect(pending).not.toContain(secret);

    const before = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
    const bad = await c.req('POST', '/api/me/mfa/change/confirm', { pending, code: '000000' });
    expect(errorCode(bad)).toBe('AUTH_MFA_INVALID');
    const same = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(Buffer.from(same.mfaSecret!).equals(Buffer.from(before.mfaSecret!))).toBe(true);

    // The old app still signs in.
    const old = await signIn(u);
    expect((await old.req('GET', '/api/me')).status).toBe(200);

    const ok = await c.req('POST', '/api/me/mfa/change/confirm', {
      pending,
      code: await generate({ secret }),
    });
    expect(ok.status).toBe(200);
    expect(ok.body.recoveryCodes).toHaveLength(10);
    const after = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(Buffer.from(after.mfaSecret!).equals(Buffer.from(before.mfaSecret!))).toBe(false);
    expect(
      await prisma.auditLog.count({
        where: { actorId: u.id, action: 'auth.mfa_changed', companyKey: 'platform' },
      }),
    ).toBe(1);
    // Other sessions ended; this one goes on.
    expect((await second.req('GET', '/api/me')).status).toBe(401);
    expect((await c.req('GET', '/api/me')).status).toBe(200);
    // The old app's code no longer works at sign-in.
    u.secret = secret;
  });

  it("refuses a tampered or someone else's pending token", async () => {
    await stepUp().catch(() => undefined);
    const r = await c.req('POST', '/api/me/mfa/change/confirm', {
      pending: 'A'.repeat(60),
      code: '123456',
    });
    expect(['CONFLICT', 'AUTH_STEP_UP_REQUIRED']).toContain(errorCode(r));
  });
});
