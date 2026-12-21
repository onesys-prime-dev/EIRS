import { generateKeyPairSync } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FakeBir } from '@eirs/fake-bir';
import {
  BirClient,
  BirError,
  buildEDocument,
  checkBaseUrl,
  classifyRequestError,
  classifyResultCode,
  loadSigningKey,
  parsePhDatetime,
  phDatetime,
  phIssueDtm,
  type EDocInput,
} from './index.js';

const ACC = '20123456';
const TIN = '123456789';
const KID = 'eis-key-1';
const taxpayer = generateKeyPairSync('rsa', { modulusLength: 2048 });
const signingKey = loadSigningKey(
  taxpayer.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
);
let bir: FakeBir;
let base: string;

beforeAll(async () => {
  bir = new FakeBir({
    applications: [
      {
        accreditationId: ACC,
        applicationId: 'app-1',
        appKey: 'application-secret-key-for-tests',
        userId: 'user1',
        password: 'pass-word-1',
        eisKeys: new Map([[KID, taxpayer.publicKey]]),
      },
    ],
    registeredTins: [TIN],
    sandboxIntervalMs: 0,
  });
  base = `http://127.0.0.1:${await bir.listen(0)}`;
});
afterAll(() => bir.close());
beforeEach(async () => {
  await fetch(`${base}/__control/reset`, { method: 'POST', body: '{}' });
  await fetch(`${base}/__control/settings`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sandboxIntervalMs: 0, autoProcessMs: 0, clockOffsetMs: 0 }),
  });
});

function client(over: Partial<ConstructorParameters<typeof BirClient>[0]> = {}) {
  return new BirClient({
    baseUrl: base,
    accreditationId: ACC,
    applicationId: 'app-1',
    appKey: 'application-secret-key-for-tests',
    userId: 'user1',
    password: 'pass-word-1',
    birPublicKeyPem: bir.birPublicKeyPem,
    eisKeyId: KID,
    signingKey,
    timeoutMs: 1500,
    ...over,
  });
}

function doc(n: number, over: Partial<EDocInput> = {}): EDocInput {
  const id = `${phDatetime(new Date()).slice(0, 8)}${ACC}${String(n).padStart(8, '0')}`.replace(
    /./g,
    (c) => c,
  );
  return {
    eisUniqueId: id,
    docType: '01',
    transClass: '01',
    documentNo: `SI-${n}`,
    issuedAt: new Date(Date.now() - 60_000),
    seller: { tin: TIN, branchCode: '00000', name: 'Sample Trading Inc.' },
    buyer: { name: 'Walk-in', tin: null, branchCode: null },
    totalSales: '100.00',
    vatAmount: '12.00',
    totalAmount: '112.00',
    lines: [
      {
        lineNo: 1,
        description: 'Widget',
        unit: 'pc',
        qty: '1.0000',
        unitPrice: '100.0000',
        amount: '100.00',
        vatAmount: '12.00',
        taxType: 'V',
      },
    ],
    ...over,
  };
}

describe('the BIR adapter against the fake BIR server', () => {
  it('logs in, sends a signed encrypted batch, and reads the registration', async () => {
    const c = client();
    const submitId = c.newSubmitId();
    const receipt = await c.submit(submitId, [buildEDocument(doc(1)), buildEDocument(doc(2))]);
    expect(receipt.ackId).toMatch(/^BIR-\d{14}-/);
    const r = await c.inquire(submitId);
    expect(r.state).toBe('completed');
    if (r.state === 'completed') {
      expect(r.documents.map((d) => d.code)).toEqual(['SUC001', 'SUC001']);
    }
  });

  it('reports a duplicate EIS unique ID as SYN003, so a resend creates no second record', async () => {
    const c = client();
    const first = c.newSubmitId();
    await c.submit(first, [buildEDocument(doc(3))]);
    const second = c.newSubmitId();
    await c.submit(second, [buildEDocument(doc(3))]);
    const r = await c.inquire(second);
    expect(r.state === 'completed' && r.documents[0]?.code).toBe('SYN003');
    expect(classifyResultCode('SYN003')).toBe('duplicate');
  });

  it('sends a credit memo as a correction with negative amounts', async () => {
    const c = client();
    const original = doc(4);
    await c.submit(c.newSubmitId(), [buildEDocument(original)]);
    const memo = buildEDocument(
      doc(5, {
        docType: '03',
        correction: { code: '01', prevUniqueId: original.eisUniqueId },
      }),
    );
    expect(memo).toMatchObject({ CorrYN: 'Y', TotalSales: '-100.00', VatAmt: '-12.00' });
    const submitId = c.newSubmitId();
    await c.submit(submitId, [memo]);
    const r = await c.inquire(submitId);
    expect(r.state === 'completed' && r.documents[0]?.code).toBe('SUC001');
  });

  it('says "processing" until BIR registers, and "unknown" for a batch BIR never got', async () => {
    await fetch(`${base}/__control/settings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ autoProcessMs: null }),
    });
    const c = client();
    const submitId = c.newSubmitId();
    await c.submit(submitId, [buildEDocument(doc(6))]);
    expect((await c.inquire(submitId)).state).toBe('processing');
    await fetch(`${base}/__control/process`, { method: 'POST', body: '{}' });
    expect((await c.inquire(submitId)).state).toBe('completed');
    expect((await c.inquire(c.newSubmitId())).state).toBe('unknown');
  });

  it('treats a lost reply as unknown: the batch is there, and asking finds it', async () => {
    await fetch(`${base}/__control/mode`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'lose-reply', target: 'invoices', times: 1 }),
    });
    const c = client();
    const submitId = c.newSubmitId();
    const err = await c.submit(submitId, [buildEDocument(doc(7))]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BirError);
    expect((err as BirError).replyLost).toBe(true);
    const r = await c.inquire(submitId);
    expect(r.state === 'completed' && r.documents[0]?.code).toBe('SUC001');
  });

  it('knows a request that never left from one whose answer was lost', async () => {
    // Nothing listens here, so the sign-in cannot even connect.
    const nowhere = client({ baseUrl: 'http://127.0.0.1:59321' });
    const err = await nowhere
      .submit(nowhere.newSubmitId(), [buildEDocument(doc(10))])
      .catch((e: unknown) => e);
    expect((err as BirError).notSent).toBe(true);
    expect((err as BirError).replyLost).toBe(false);
    expect((err as BirError).action).toBe('retry');
  });

  it('times out when BIR does not answer', async () => {
    await fetch(`${base}/__control/mode`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'timeout', target: 'invoices', times: 1 }),
    });
    const c = client({ timeoutMs: 400 });
    const err = await c.submit(c.newSubmitId(), [buildEDocument(doc(8))]).catch((e: unknown) => e);
    expect((err as BirError).kind).toBe('timeout');
    expect((err as BirError).action).toBe('retry');
  });

  it('logs in again when BIR says the token is no good (E03), once', async () => {
    const c = client();
    await c.login();
    // A second client holds no session; sharing BIR's reused token would hide the case, so force a new one.
    const other = client();
    await other.login(true);
    // The first client's token was replaced? BIR reuses it, so ask a fresh session after a reset.
    await fetch(`${base}/__control/reset`, { method: 'POST', body: '{}' });
    const submitId = c.newSubmitId();
    await c.submit(submitId, [buildEDocument(doc(9))]);
    expect((await c.inquire(submitId)).state).toBe('completed');
  });

  it('refuses a clock BIR does not accept, a wrong password and a wrong key ID, each by its code', async () => {
    await fetch(`${base}/__control/settings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ clockOffsetMs: 20 * 60_000 }),
    });
    const skewed = await client()
      .login()
      .catch((e: unknown) => e);
    expect((skewed as BirError).code).toBe('E05');
    await fetch(`${base}/__control/settings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ clockOffsetMs: 0 }),
    });
    const badPass = await client({ password: 'wrong' })
      .login()
      .catch((e: unknown) => e);
    expect((badPass as BirError).code).toBe('E23');
    expect((badPass as BirError).action).toBe('fix_and_retry');
    const badKid = await client({ eisKeyId: 'nope' })
      .submit(client().newSubmitId(), [buildEDocument(doc(10))])
      .catch((e: unknown) => e);
    expect((badKid as BirError).code).toBe('E12');
  });

  it('never puts a password or key in an error message', async () => {
    const err = (await client({ password: 'S3cret-pass-word' })
      .login()
      .catch((e: unknown) => e)) as BirError;
    expect(String(err.message)).not.toContain('S3cret-pass-word');
    expect(JSON.stringify({ ...err, message: err.message, stack: err.stack })).not.toContain(
      'application-secret-key-for-tests',
    );
  });
});

describe('addresses and codes', () => {
  it('allows https anywhere and http only to this machine', () => {
    expect(() => checkBaseUrl('https://eis.example.gov.ph')).not.toThrow();
    expect(() => checkBaseUrl('http://127.0.0.1:4000')).not.toThrow();
    expect(() => checkBaseUrl('http://eis.example.gov.ph')).toThrow();
    expect(() => checkBaseUrl('https://user:pw@eis.example.gov.ph')).toThrow();
    expect(() => checkBaseUrl('not a url')).toThrow();
  });

  it('classifies request and result codes', () => {
    expect(classifyRequestError('E19')).toBe('retry');
    expect(classifyRequestError('E03')).toBe('retry');
    expect(classifyRequestError('E14')).toBe('duplicate');
    expect(classifyRequestError('E07')).toBe('fix_and_retry');
    expect(classifyRequestError('E22')).toBe('permanent');
    expect(classifyResultCode('SUC001')).toBe('success');
    expect(classifyResultCode('ERR001')).toBe('fix_and_retry');
    expect(classifyResultCode('ERR004')).toBe('permanent');
    expect(classifyResultCode('SOMETHING_NEW')).toBe('permanent');
  });

  it('writes Philippine time both ways', () => {
    const t = new Date('2026-12-16T16:30:05Z');
    expect(phDatetime(t)).toBe('20261217003005');
    expect(parsePhDatetime('20261217003005')?.toISOString()).toBe(t.toISOString());
    expect(phIssueDtm(t)).toBe('2026-12-17 00:30:05');
    expect(parsePhDatetime('20261340003005')).toBeNull();
  });

  it('refuses malformed documents before signing', () => {
    expect(() => buildEDocument(doc(1, { lines: [] }))).toThrow();
    expect(() => buildEDocument(doc(1, { totalSales: '100' }))).toThrow();
    expect(() =>
      buildEDocument(doc(1, { seller: { tin: '12', branchCode: '00000', name: 'x' } })),
    ).toThrow();
  });
});
