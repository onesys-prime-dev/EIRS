/**
 * BIR's result callback through the real API, with an in-process fake BIR that really calls it
 * (decision C15). The callback is only a hint: it must check BIR's signature, and the most it may
 * do is bring forward the next question about a batch. All data is made up.
 */
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FakeBir } from '@eirs/fake-bir';
import { BirClient, aesEncrypt, hmacHeader, phDatetime } from '@eirs/bir-adapter';
import { saveBirSession } from '@eirs/db';
import { uuidv7 } from '@eirs/shared';
import {
  base,
  cfg,
  makeCompany,
  prisma,
  startApp,
  stopApp,
  type TestCompany,
} from './testing/harness.js';

const ACC = '20123456';
const KID = 'eis-key-1';
const APP_KEY = 'application-secret-key-for-tests';
const BIR_PASSWORD = 'bir-password-made-up-1';
const PATH = '/api/v1/receive_invoice_result';
const FAR = new Date('2100-01-01T00:00:00Z');
const taxpayer = generateKeyPairSync('rsa', { modulusLength: 2048 });

let bir: FakeBir;
let birUrl: string;
let A: TestCompany;
let B: TestCompany;
let client: BirClient;
let sessionKey: string;

const control = (path: string, body: object = {}) =>
  fetch(`${birUrl}/__control/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

async function makeBatch(companyId: string, submitId = `S${randomBytes(8).toString('hex')}`) {
  await prisma.transmissionBatch.create({
    data: {
      id: uuidv7(),
      companyId,
      environment: 'fake',
      submitId,
      docCount: 1,
      requestSha256: randomBytes(32),
      submittedAt: new Date(),
      nextInquiryAt: FAR,
    },
  });
  return submitId;
}
const nextInquiry = async (submitId: string) =>
  (await prisma.transmissionBatch.findUniqueOrThrow({ where: { submitId } })).nextInquiryAt;

/** A callback as BIR would make it, with parts that tests can spoil. */
function callback(
  submitId: string,
  over: {
    key?: string;
    bodyKey?: string;
    path?: string;
    datetime?: string;
    applicationId?: string;
    authorization?: string;
    body?: unknown;
  } = {},
) {
  const path = over.path ?? PATH;
  const datetime = over.datetime ?? phDatetime(new Date());
  const key = over.key ?? sessionKey;
  return fetch(`${base}${path}`, {
    method: 'PUT',
    headers: {
      'content-type': 'application/json',
      accreditationId: ACC,
      applicationId: over.applicationId ?? 'app-1',
      datetime,
      authorization: over.authorization ?? hmacHeader(key, datetime, 'PUT', path),
    },
    body: JSON.stringify(
      over.body ?? {
        data: aesEncrypt(
          over.bodyKey ?? key,
          JSON.stringify({ submitId, processStatusCode: '01', processedDocuments: [] }),
        ),
      },
    ),
  });
}
const refusedCode = async (r: Response) =>
  ((await r.json()) as { error?: { code?: string } }).error?.code;

beforeAll(async () => {
  bir = new FakeBir({
    applications: [
      {
        accreditationId: ACC,
        applicationId: 'app-1',
        appKey: APP_KEY,
        userId: 'user1',
        password: BIR_PASSWORD,
        eisKeys: new Map([[KID, taxpayer.publicKey]]),
      },
    ],
    registeredTins: [],
    sandboxIntervalMs: 0,
  });
  birUrl = `http://127.0.0.1:${await bir.listen(0)}`;
  await startApp({ birCallback: true });
  A = await makeCompany('cb-A');
  B = await makeCompany('cb-B');
  // The company's sender: it logs in to the fake BIR and the key is kept, as the worker does.
  client = new BirClient(
    {
      baseUrl: birUrl,
      accreditationId: ACC,
      applicationId: 'app-1',
      appKey: APP_KEY,
      userId: 'user1',
      password: BIR_PASSWORD,
      birPublicKeyPem: bir.birPublicKeyPem,
      eisKeyId: KID,
      signingKey: taxpayer.privateKey,
    },
    {
      onSession: async (s) => {
        sessionKey = s.sessionKey;
        await saveBirSession(prisma, cfg.fieldKeys, {
          companyId: A.id,
          environment: 'fake',
          accreditationId: ACC,
          applicationId: 'app-1',
          sessionKey: s.sessionKey,
          expiresAt: s.expiresAt,
        });
      },
    },
  );
  // Made-up logins of earlier runs share these IDs.
  await prisma.birSession.deleteMany({ where: { accreditationId: ACC } });
  await client.login();
});
afterAll(async () => {
  await bir.close();
  await stopApp();
});
beforeEach(() => {
  cfg.birCallback = true;
});

describe('BIR result callback', () => {
  it('keeps the session key encrypted, not in the clear', async () => {
    const row = await prisma.birSession.findUniqueOrThrow({
      where: { companyId_environment: { companyId: A.id, environment: 'fake' } },
    });
    expect(Buffer.from(row.sessionKeyEnc).includes(Buffer.from(sessionKey))).toBe(false);
    expect(row.accreditationId).toBe(ACC);
  });

  it('end to end: BIR itself calls the API when a batch is done, and the next question moves up', async () => {
    const submitId = client.newSubmitId();
    await makeBatch(A.id, submitId);
    await control(`apps/app-1/callback`, { url: base });
    await client.submit(submitId, [
      { EisUniqueId: `${phDatetime(new Date()).slice(0, 8)}${ACC}00000001`, DocType: '01' },
    ]);
    await expect
      .poll(async () => (await nextInquiry(submitId))!.getTime() < Date.now() + 1000, {
        timeout: 5000,
      })
      .toBe(true);
    const state = (await (await fetch(`${birUrl}/__control/state`)).json()) as {
      callbacks: { status?: number; error?: string }[];
    };
    expect(state.callbacks.at(-1)).toMatchObject({ status: 200 });
    await control(`apps/app-1/callback`, { url: null });
  });

  it('accepts a signed call on the path without a version too', async () => {
    const submitId = await makeBatch(A.id);
    const r = await callback(submitId, { path: '/api/receive_invoice_result' });
    expect(r.status).toBe(200);
    expect((await nextInquiry(submitId))!.getTime()).toBeLessThan(Date.now() + 1000);
  });

  it('settles nothing: no document or batch result changes, only the time of the next question', async () => {
    const submitId = await makeBatch(A.id);
    expect((await callback(submitId)).status).toBe(200);
    const b = await prisma.transmissionBatch.findUniqueOrThrow({ where: { submitId } });
    expect(b.status).toBe('submitted');
    expect(b.inquiries).toBe(0);
    expect(b.responseCode).toBeNull();
  });

  it('refuses a wrong signature, a wrong key, an old time and an unknown sender, all the same way', async () => {
    const submitId = await makeBatch(A.id);
    const spoiled = [
      await callback(submitId, { authorization: 'Bearer AAAA' }),
      await callback(submitId, { key: randomBytes(16).toString('hex') }),
      await callback(submitId, { datetime: phDatetime(new Date(Date.now() - 20 * 60_000)) }),
      await callback(submitId, { applicationId: 'someone-else' }),
      await callback(submitId, { path: '/api/v1/receive_invoice_result?x=1' }),
    ];
    const bodies = [];
    for (const r of spoiled) {
      expect(r.status).toBe(401);
      bodies.push(await refusedCode(r));
    }
    expect(new Set(bodies)).toEqual(new Set(['CALLBACK_REFUSED']));
    expect(await nextInquiry(submitId)).toEqual(FAR);
  });

  it('refuses a body that was changed after signing (encrypted under another key)', async () => {
    const submitId = await makeBatch(A.id);
    const r = await callback(submitId, { bodyKey: randomBytes(16).toString('hex') });
    expect(r.status).toBe(401);
    expect(await nextInquiry(submitId)).toEqual(FAR);
    expect((await callback(submitId, { body: { data: 123 } })).status).toBe(401);
    expect((await callback(submitId, { body: [] })).status).toBe(401);
  });

  it('cannot reach another company: a valid callback naming its batch changes nothing there', async () => {
    const theirs = await makeBatch(B.id);
    const r = await callback(theirs);
    expect(r.status).toBe(200); // BIR's call is genuine; there is just nothing of this company's to move
    expect(await nextInquiry(theirs)).toEqual(FAR);
  });

  it('does not move a batch that is already settled', async () => {
    const submitId = await makeBatch(A.id);
    await prisma.transmissionBatch.update({ where: { submitId }, data: { status: 'resolved' } });
    expect((await callback(submitId)).status).toBe(200);
    expect(await nextInquiry(submitId)).toEqual(FAR);
  });

  it('refuses once the login has ended', async () => {
    const submitId = await makeBatch(A.id);
    await prisma.birSession.update({
      where: { companyId_environment: { companyId: A.id, environment: 'fake' } },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect((await callback(submitId)).status).toBe(401);
    await client.login(true); // a new login is kept again
    expect((await callback(submitId)).status).toBe(200);
  });

  it('is not there at all unless it is switched on', async () => {
    cfg.birCallback = false;
    const submitId = await makeBatch(A.id);
    const r = await callback(submitId);
    expect(r.status).toBe(404);
    expect(await nextInquiry(submitId)).toEqual(FAR);
  });
});
