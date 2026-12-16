import { constants, generateKeyPairSync, publicEncrypt, sign, type KeyObject } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  FakeBir,
  aesDecrypt,
  aesEncrypt,
  hmacHeader,
  newSubmitId,
  phDatetime,
  randomKey32,
} from './index.js';

const ACC = '20123456';
const APP = 'app-test-1';
const APP_KEY = 'application-secret-key-for-tests';
const USER = 'user1';
const PASS = 'pass-word-1';
const KID = 'eis-key-1';
const TIN = '123456789';

const taxpayer = generateKeyPairSync('rsa', { modulusLength: 2048 });
let bir: FakeBir;
let base: string;

beforeAll(async () => {
  bir = new FakeBir({
    applications: [
      {
        accreditationId: ACC,
        applicationId: APP,
        appKey: APP_KEY,
        userId: USER,
        password: PASS,
        eisKeys: new Map([[KID, taxpayer.publicKey]]),
      },
    ],
    registeredTins: [TIN],
    sandboxIntervalMs: 0,
  });
  base = `http://127.0.0.1:${await bir.listen(0)}`;
});

afterAll(async () => {
  await bir.close();
});

beforeEach(async () => {
  await control('/__control/reset', {});
  await control('/__control/settings', {
    sandboxIntervalMs: 0,
    autoProcessMs: 0,
    clockOffsetMs: 0,
  });
});

// ───────── a minimal client of BIR's protocol ─────────

async function control(path: string, body?: unknown) {
  const r = await fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return r.json() as Promise<Record<string, unknown>>;
}

interface CallOpts {
  hmacKey: string;
  token?: string;
  body?: unknown;
  datetime?: string;
  accreditationId?: string;
  timeoutMs?: number;
}

async function call(method: string, path: string, o: CallOpts) {
  const dt = o.datetime ?? phDatetime();
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accreditationId: o.accreditationId ?? ACC,
    applicationId: APP,
    datetime: dt,
    authorization: hmacHeader(o.hmacKey, dt, method, path),
  };
  if (o.token) headers.authToken = o.token;
  const r = await fetch(base + path, {
    method,
    headers,
    body: o.body === undefined ? undefined : JSON.stringify(o.body),
    signal: AbortSignal.timeout(o.timeoutMs ?? 5_000),
  });
  return { status: r.status, json: (await r.json()) as { data?: string; errorCode?: string } };
}

async function birPublicKey(): Promise<string> {
  return (await fetch(base + '/__control/public-key')).text();
}

async function login(password = PASS, authKey = randomKey32()) {
  const data = publicEncrypt(
    { key: await birPublicKey(), padding: constants.RSA_PKCS1_PADDING },
    Buffer.from(JSON.stringify({ userId: USER, password, authKey })),
  ).toString('base64');
  const r = await call('POST', '/api/authentication', {
    hmacKey: APP_KEY,
    body: { data, forceRefreshToken: false },
  });
  if (!r.json.data) return { ...r, session: undefined };
  const session = JSON.parse(aesDecrypt(authKey, r.json.data)) as {
    authToken: string;
    sessionKey: string;
    tokenExpiry: string;
  };
  return { ...r, session };
}

function jws(payload: unknown, key: KeyObject = taxpayer.privateKey, kid = KID): string {
  const h = Buffer.from(JSON.stringify({ kid, alg: 'RS256' })).toString('base64url');
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const s = sign('sha256', Buffer.from(`${h}.${p}`), key).toString('base64url');
  return `${h}.${p}.${s}`;
}

let seq = 0;
function doc(over: Record<string, unknown> = {}) {
  const today = phDatetime();
  const ymd = today.slice(0, 8);
  seq += 1;
  return {
    EisUniqueId: `${ymd}${ACC}${String(seq).padStart(8, '0')}`,
    DocType: '01',
    TransClass: '01',
    CompInvoiceId: `INV-${String(seq).padStart(10, '0')}`,
    IssueDtm: `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)} 00:00:01`,
    SellerTin: TIN,
    SellerBranchCd: '00000',
    CorrYN: 'N',
    TaxType: 'V',
    TotalSales: '1120.00',
    VatAmt: '120.00',
    ItemList: [{ ItemNm: 'Widget', Qty: '1', UnitPrice: '1120.00' }],
    ...over,
  };
}

async function submit(
  sessionKey: string,
  token: string,
  docs: string[],
  submitId = newSubmitId(ACC),
) {
  const r = await call('POST', '/api/invoices', {
    hmacKey: sessionKey,
    token,
    body: { submitId, eisKeyId: KID, data: aesEncrypt(sessionKey, docs.join(',')) },
  });
  return {
    ...r,
    submitId,
    ack: r.json.data
      ? (JSON.parse(aesDecrypt(sessionKey, r.json.data)) as { refSubmitId: string; ackId: string })
      : null,
  };
}

async function inquire(sessionKey: string, token: string, submitId: string) {
  const r = await call('GET', `/api/invoices/${submitId}/result`, { hmacKey: sessionKey, token });
  return r.json.data
    ? (JSON.parse(aesDecrypt(sessionKey, r.json.data)) as {
        processStatusCode: string;
        failReasonCode?: string;
        successCountQuantity?: number;
        processedDocuments?: { invoiceUid: string; resultStatusCode: string }[];
      })
    : r;
}

async function session() {
  const { session } = await login();
  if (!session) throw new Error('login failed');
  return session;
}

// ───────── tests ─────────

describe('protocol helpers', () => {
  it('AES-256-CBC round-trips with the key-derived IV', () => {
    const k = randomKey32();
    expect(aesDecrypt(k, aesEncrypt(k, 'hello, BIR'))).toBe('hello, BIR');
  });

  it('formats Philippine time', () => {
    expect(phDatetime(new Date('2026-12-31T16:30:05Z'))).toBe('20270101003005');
  });
});

describe('authentication', () => {
  it('returns a token and session key encrypted with the authKey', async () => {
    const r = await login();
    expect(r.status).toBe(200);
    expect(r.session!.sessionKey).toHaveLength(32);
    expect(r.session!.authToken.length).toBeGreaterThan(20);
  });

  it('reuses the token until it expires', async () => {
    const a = await session();
    const b = await session();
    expect(b.authToken).toBe(a.authToken);
  });

  it('refuses a wrong password (E23), a bad authKey (E24) and a wrong HMAC (E04)', async () => {
    expect((await login('wrong')).json.errorCode).toBe('E23');
    expect((await login(PASS, 'short')).json.errorCode).toBe('E24');
    const r = await call('POST', '/api/authentication', {
      hmacKey: 'not-the-app-key',
      body: { data: 'x' },
    });
    expect(r.json.errorCode).toBe('E04');
  });

  it('refuses a clock more than 10 minutes off (E05) and a wrong cert number (E01)', async () => {
    const off = phDatetime(new Date(Date.now() - 11 * 60_000));
    const r = await call('POST', '/api/authentication', {
      hmacKey: APP_KEY,
      body: {},
      datetime: off,
    });
    expect(r.json.errorCode).toBe('E05');
    const r2 = await call('POST', '/api/authentication', {
      hmacKey: APP_KEY,
      body: {},
      accreditationId: '20999999',
    });
    expect(r2.json.errorCode).toBe('E01');
  });

  it('expires tokens after 6 hours (E03)', async () => {
    const s = await session();
    await control('/__control/settings', { clockOffsetMs: 6 * 3600_000 + 1000 });
    const r = await call('POST', '/api/invoices', {
      hmacKey: s.sessionKey,
      token: s.authToken,
      body: {},
      datetime: phDatetime(new Date(Date.now() + 6 * 3600_000 + 1000)),
    });
    expect(r.json.errorCode).toBe('E03');
  });
});

describe('issuance and inquiry', () => {
  it('accepts a valid invoice and registers it (SUC001)', async () => {
    const s = await session();
    const d = doc();
    const r = await submit(s.sessionKey, s.authToken, [jws(d)]);
    expect(r.status).toBe(200);
    expect(r.ack!.refSubmitId).toBe(r.submitId);
    expect(r.ack!.ackId).toMatch(/^BIR-\d{14}-[A-Z0-9]{5}$/);
    const q = await inquire(s.sessionKey, s.authToken, r.submitId);
    expect(q).toMatchObject({ processStatusCode: '01', successCountQuantity: 1 });
    expect((q as { processedDocuments: unknown[] }).processedDocuments).toEqual([
      { invoiceUid: d.EisUniqueId, resultStatusCode: 'SUC001', description: 'Success' },
    ]);
  });

  it('gives each failing document its own result code', async () => {
    const s = await session();
    const dup = doc();
    await submit(s.sessionKey, s.authToken, [jws(dup)]);
    const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const cases: [Record<string, unknown>, string, KeyObject?][] = [
      [dup, 'SYN003'],
      [doc(), 'SYN002', other.privateKey],
      [doc({ SellerTin: '999999999' }), 'ERR001'],
      [doc({ EisUniqueId: `20200101${ACC}ABCDEFGH` }), 'ERR002'],
      [doc({ EisUniqueId: `${phDatetime().slice(0, 8)}20999999ABCDEFGH` }), 'ERR006'],
      [doc({ TaxType: 'E', VatAmt: '1.00' }), 'ERR004'],
      [doc({ TotalSales: '-100.00', VatAmt: '12.00' }), 'ERR004'],
      [doc({ DocType: '02' }), 'ERR011'],
      [doc({ TransClass: '09' }), 'ERR014'],
      [doc({ CorrYN: 'Y', CorrectionCd: '04', PrevUniqueId: `20200101${ACC}ZZZZZZZZ` }), 'ERR007'],
      [doc({ ItemList: [] }), 'SYN004'],
    ];
    const r = await submit(
      s.sessionKey,
      s.authToken,
      cases.map(([d, , k]) => jws(d, k)),
    );
    const q = (await inquire(s.sessionKey, s.authToken, r.submitId)) as {
      processedDocuments: { resultStatusCode: string }[];
    };
    expect(q.processedDocuments.map((p) => p.resultStatusCode)).toEqual(
      cases.map(([, code]) => code),
    );
  });

  it('accepts a credit memo that corrects a registered invoice', async () => {
    const s = await session();
    const inv = doc();
    await submit(s.sessionKey, s.authToken, [jws(inv)]);
    const cm = doc({
      DocType: '03',
      CorrYN: 'Y',
      CorrectionCd: '04',
      PrevUniqueId: inv.EisUniqueId,
      TotalSales: '-1120.00',
      VatAmt: '-120.00',
    });
    const r = await submit(s.sessionKey, s.authToken, [jws(cm)]);
    const q = (await inquire(s.sessionKey, s.authToken, r.submitId)) as {
      processedDocuments: { resultStatusCode: string }[];
    };
    expect(q.processedDocuments[0]!.resultStatusCode).toBe('SUC001');
  });

  it('refuses a duplicated submitId (E14) and more than 100 documents (E22)', async () => {
    const s = await session();
    const r = await submit(s.sessionKey, s.authToken, [jws(doc())]);
    const again = await submit(s.sessionKey, s.authToken, [jws(doc())], r.submitId);
    expect(again.json.errorCode).toBe('E14');
    const many = Array.from({ length: 101 }, () => jws(doc()));
    expect((await submit(s.sessionKey, s.authToken, many)).json.errorCode).toBe('E22');
  });

  it('answers FRS001 for an unknown submitId', async () => {
    const s = await session();
    expect(await inquire(s.sessionKey, s.authToken, newSubmitId(ACC))).toMatchObject({
      processStatusCode: '03',
      failReasonCode: 'FRS001',
    });
  });

  it('keeps submissions "in processing" until registration runs', async () => {
    await control('/__control/settings', { autoProcessMs: null });
    const s = await session();
    const r = await submit(s.sessionKey, s.authToken, [jws(doc())]);
    expect(await inquire(s.sessionKey, s.authToken, r.submitId)).toMatchObject({
      processStatusCode: '02',
    });
    await control('/__control/process', {});
    expect(await inquire(s.sessionKey, s.authToken, r.submitId)).toMatchObject({
      processStatusCode: '01',
    });
  });
});

describe('scenarios', () => {
  it('throttles the sandbox to one call per interval (E19)', async () => {
    const s = await session();
    await control('/__control/settings', { sandboxIntervalMs: 60_000 });
    await submit(s.sessionKey, s.authToken, [jws(doc())]);
    const r = await submit(s.sessionKey, s.authToken, [jws(doc())]);
    expect(r.status).toBe(429);
    expect(r.json.errorCode).toBe('E19');
  });

  it('rejects every document with the chosen code', async () => {
    const s = await session();
    await control('/__control/mode', {
      kind: 'reject',
      target: 'invoices',
      rejectCode: 'ERR001',
      times: 1,
    });
    const r = await submit(s.sessionKey, s.authToken, [jws(doc()), jws(doc())]);
    const q = (await inquire(s.sessionKey, s.authToken, r.submitId)) as {
      processedDocuments: { resultStatusCode: string }[];
    };
    expect(q.processedDocuments.map((p) => p.resultStatusCode)).toEqual(['ERR001', 'ERR001']);
    const next = await submit(s.sessionKey, s.authToken, [jws(doc())]);
    expect(next.status).toBe(200);
  });

  it('can store a submission and lose the reply', async () => {
    const s = await session();
    await control('/__control/mode', { kind: 'lose-reply', target: 'invoices', times: 1 });
    const submitId = newSubmitId(ACC);
    await expect(submit(s.sessionKey, s.authToken, [jws(doc())], submitId)).rejects.toThrow();
    // The client asks by submitId and learns it was received.
    expect(await inquire(s.sessionKey, s.authToken, submitId)).toMatchObject({
      processStatusCode: '01',
    });
  });

  it('can time out', async () => {
    const s = await session();
    await control('/__control/mode', { kind: 'timeout', target: 'invoices', times: 1 });
    await expect(
      call('POST', '/api/invoices', {
        hmacKey: s.sessionKey,
        token: s.authToken,
        body: {},
        timeoutMs: 300,
      }),
    ).rejects.toThrow();
  });

  it('can fail with E99', async () => {
    await control('/__control/mode', { kind: 'error', target: 'auth', times: 1 });
    const r = await login();
    expect(r.status).toBe(500);
    expect(r.json.errorCode).toBe('E99');
  });

  it('sends the result to the callback URL with PUT', async () => {
    const received: { method?: string; url?: string; body: string }[] = [];
    const cb: Server = createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        received.push({ method: req.method, url: req.url, body });
        res.writeHead(200).end('{}');
      });
    });
    await new Promise<void>((r) => cb.listen(0, '127.0.0.1', r));
    const port = (cb.address() as AddressInfo).port;
    await control(`/__control/apps/${APP}/callback`, { url: `http://127.0.0.1:${port}` });
    const s = await session();
    const r = await submit(s.sessionKey, s.authToken, [jws(doc())]);
    await expect.poll(() => received.length, { timeout: 3000 }).toBe(1);
    expect(received[0]!.method).toBe('PUT');
    expect(received[0]!.url).toBe('/api/v1/receive_invoice_result');
    const payload = JSON.parse(
      aesDecrypt(s.sessionKey, (JSON.parse(received[0]!.body) as { data: string }).data),
    ) as Record<string, unknown>;
    expect(payload).toMatchObject({ submitId: r.submitId, processStatusCode: '01' });
    await control(`/__control/apps/${APP}/callback`, { url: null });
    await new Promise<void>((r) => cb.close(() => r()));
  });
});
