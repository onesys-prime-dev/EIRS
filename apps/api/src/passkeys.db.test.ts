/**
 * Passkeys as the second step (SEC-AU-3), against DB_TEST_NAME with a software authenticator:
 * adding needs a recent step-up; sign-in and step-up work; an answer cannot be replayed, used for
 * another purpose, taken from another site or given by another user's passkey.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SoftPasskey } from './testing/authenticator.js';
import {
  cfg,
  Client,
  fresh,
  mailer,
  makeCompany,
  makeUser,
  PASSWORD,
  prisma,
  signIn,
  startApp,
  stopApp,
  type TestCompany,
  type TestUser,
} from './testing/harness.js';

let A: TestCompany;
let admin: TestUser;
let user: TestUser;
let other: TestUser;
let key: SoftPasskey;

beforeAll(async () => {
  await startApp();
  A = await makeCompany('PK');
  admin = await makeUser('pk-admin', [{ companyId: A.id, role: 'client_admin' }]);
  user = await makeUser('pk-user', [{ companyId: A.id, role: 'encoder' }]);
  other = await makeUser('pk-other', [{ companyId: A.id, role: 'encoder' }]);
  key = new SoftPasskey(cfg.appOrigin);
});

afterAll(stopApp);

type Options = { challenge: string };

async function stepUp(c: Client, u: TestUser): Promise<void> {
  const r = await c.req('POST', '/api/auth/step-up', { password: PASSWORD, code: await fresh(u) });
  expect(r.status).toBe(204);
}

async function addPasskey(c: Client, passkey: SoftPasskey, name: string) {
  const o = await c.req('POST', '/api/me/passkeys/options', {});
  expect(o.status).toBe(200);
  return c.req('POST', '/api/me/passkeys', {
    name,
    response: passkey.create(o.body as unknown as Options),
  });
}

/** Signs in as far as the password, then asks for a passkey challenge. */
async function atSecondStep(u: TestUser): Promise<{ c: Client; options: Options }> {
  const c = new Client();
  const login = await c.req('POST', '/api/auth/login', { email: u.email, password: PASSWORD });
  expect(login.status).toBe(200);
  const o = await c.req('POST', '/api/auth/passkey/options', {});
  expect(o.status).toBe(200);
  return { c, options: o.body as unknown as Options };
}

describe('adding a passkey', () => {
  it('needs a recent step-up', async () => {
    const c = await signIn(user);
    const r = await c.req('POST', '/api/me/passkeys/options', {});
    expect(r.status).toBe(403);
    expect(r.body).toMatchObject({ error: { code: 'AUTH_STEP_UP_REQUIRED' } });
  });

  it('stores it, lists it, records it and emails the owner', async () => {
    const c = await signIn(user);
    await stepUp(c, user);
    mailer.sent.length = 0;
    expect((await addPasskey(c, key, 'Office laptop')).status).toBe(204);
    const list = await c.req('GET', '/api/me/passkeys');
    expect(list.body).toEqual([expect.objectContaining({ name: 'Office laptop' })]);
    expect(mailer.sent.some((m) => m.to === user.email && m.subject.includes('passkey'))).toBe(
      true,
    );
    const audited = await prisma.auditLog.findFirst({
      where: { action: 'auth.passkey_added', entityId: user.id },
    });
    expect(audited).not.toBeNull();
  });

  it('refuses the same passkey twice', async () => {
    const c = await signIn(user);
    await stepUp(c, user);
    const r = await addPasskey(c, key, 'Again');
    expect(r.status).toBe(409);
  });

  it('refuses an answer made for another site or without the owner checked', async () => {
    const c = await signIn(other);
    await stepUp(c, other);
    for (const bad of [
      new SoftPasskey('http://evil.example', 'localhost'),
      new SoftPasskey(cfg.appOrigin, 'evil.example'),
      new SoftPasskey(cfg.appOrigin, 'localhost', false),
    ]) {
      const r = await addPasskey(c, bad, 'Bad');
      expect(r.status).toBe(401);
      expect(r.body).toMatchObject({ error: { code: 'AUTH_MFA_INVALID' } });
    }
    expect(await prisma.webauthnCredential.count({ where: { userId: other.id } })).toBe(0);
  });
});

describe('signing in with a passkey', () => {
  it('login says a passkey is there, and it completes the second step', async () => {
    const c = new Client();
    const login = await c.req('POST', '/api/auth/login', { email: user.email, password: PASSWORD });
    expect(login.body).toMatchObject({ passkey: true });
    const before = c.cookie;
    const o = await c.req('POST', '/api/auth/passkey/options', {});
    const r = await c.req('POST', '/api/auth/passkey', {
      response: key.get(o.body as unknown as Options),
    });
    expect(r.status).toBe(200);
    expect(c.cookie).not.toBe(before);
    expect((await c.req('GET', '/api/me')).status).toBe(200);
  });

  it('the password step alone still opens nothing', async () => {
    const { c } = await atSecondStep(user);
    expect((await c.req('GET', '/api/me')).status).toBe(401);
  });

  it('an answer works once', async () => {
    const { c, options } = await atSecondStep(user);
    const answer = key.get(options);
    expect((await c.req('POST', '/api/auth/passkey', { response: answer })).status).toBe(200);
    const { c: c2 } = await atSecondStep(user);
    const replay = await c2.req('POST', '/api/auth/passkey', { response: answer });
    expect(replay.status).toBe(401);
  });

  it('refuses a challenge older than 5 minutes', async () => {
    const { c, options } = await atSecondStep(user);
    await prisma.session.updateMany({
      where: { userId: user.id, webauthnPurpose: 'login' },
      data: { webauthnAt: new Date(Date.now() - 6 * 60_000) },
    });
    const r = await c.req('POST', '/api/auth/passkey', { response: key.get(options) });
    expect(r.status).toBe(401);
  });

  it('refuses a copied passkey whose counter went back', async () => {
    const { c, options } = await atSecondStep(user);
    const now = key.counter;
    key.counter = 0; // the next answer carries 1, below what the server has seen
    const r = await c.req('POST', '/api/auth/passkey', { response: key.get(options) });
    expect(r.status).toBe(401);
    key.counter = now;
  });

  it("refuses another user's passkey", async () => {
    const c = await signIn(other);
    await stepUp(c, other);
    const theirs = new SoftPasskey(cfg.appOrigin);
    expect((await addPasskey(c, theirs, 'Theirs')).status).toBe(204);

    const { c: victim, options } = await atSecondStep(user);
    const r = await victim.req('POST', '/api/auth/passkey', { response: theirs.get(options) });
    expect(r.status).toBe(401);
    expect((await victim.req('GET', '/api/me')).status).toBe(401);
  });

  it('a user with no passkey is told so', async () => {
    const c = new Client();
    await c.req('POST', '/api/auth/login', { email: admin.email, password: PASSWORD });
    const r = await c.req('POST', '/api/auth/passkey/options', {});
    expect(r.status).toBe(409);
  });
});

describe('step-up with a passkey', () => {
  it('needs the password and a step-up challenge; a sign-in answer does not count', async () => {
    const c = await signIn(user);

    const o = await c.req('POST', '/api/auth/step-up/passkey/options', {});
    const wrongPassword = await c.req('POST', '/api/auth/step-up/passkey', {
      password: 'not the password at all',
      response: key.get(o.body as unknown as Options),
    });
    expect(wrongPassword.status).toBe(401);

    const o2 = await c.req('POST', '/api/auth/step-up/passkey/options', {});
    const ok = await c.req('POST', '/api/auth/step-up/passkey', {
      password: PASSWORD,
      response: key.get(o2.body as unknown as Options),
    });
    expect(ok.status).toBe(204);
    expect((await c.req('POST', '/api/me/passkeys/options', {})).status).toBe(200);

    // That last call left a 'register' challenge: it cannot be answered as a step-up.
    const session = await prisma.session.findFirstOrThrow({
      where: { userId: user.id, webauthnPurpose: 'register' },
    });
    const cross = await c.req('POST', '/api/auth/step-up/passkey', {
      password: PASSWORD,
      response: key.get({
        challenge: Buffer.from(session.webauthnChallenge!).toString('base64url'),
      }),
    });
    expect(cross.status).toBe(401);
  });
});

describe('removing', () => {
  it('cannot remove another user’s passkey', async () => {
    const mine = await prisma.webauthnCredential.findFirstOrThrow({ where: { userId: user.id } });
    const c = await signIn(other);
    await stepUp(c, other);
    expect((await c.req('DELETE', `/api/me/passkeys/${mine.id}`)).status).toBe(404);
  });

  it('an administrator reset of two-step removes passkeys too', async () => {
    const c = await signIn(admin, A.id);
    await stepUp(c, admin);
    const r = await c.req('POST', `/api/users/${other.id}/reset-mfa`, {});
    expect(r.status).toBe(204);
    expect(await prisma.webauthnCredential.count({ where: { userId: other.id } })).toBe(0);
  });

  it('the owner removes their own, and it stops working', async () => {
    const c = await signIn(user);
    await stepUp(c, user);
    const list = (await c.req('GET', '/api/me/passkeys')).body as unknown as { id: string }[];
    expect((await c.req('DELETE', `/api/me/passkeys/${list[0]!.id}`)).status).toBe(204);
    const next = new Client();
    const login = await next.req('POST', '/api/auth/login', {
      email: user.email,
      password: PASSWORD,
    });
    expect(login.body).toMatchObject({ passkey: false });
    expect((await next.req('POST', '/api/auth/passkey/options', {})).status).toBe(409);
  });
});
