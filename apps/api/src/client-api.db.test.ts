/**
 * Step 7 end to end against DB_TEST_NAME: API keys, the client API and the test company
 * (Gate 7: a repeated request never makes a second invoice; a key sees only its own branch).
 * All data is made up.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { manilaDate, uuidv7 } from '@eirs/shared';
import {
  base,
  type Client,
  cfg,
  fresh,
  PASSWORD,
  mailer,
  makeCompany,
  makeUser,
  prisma,
  signIn,
  startApp,
  stopApp,
  type TestCompany,
  type TestUser,
} from './testing/harness.js';
import { notifyExpiringKeys } from './modules/integration/key-expiry.js';

let A: TestCompany;
let B: TestCompany;
let admin: Client;
let other: Client;
let adminUser: TestUser;
let branch2: string;

/** Keys of company A's head office, company A's second branch, and company B. */
let pos: Key;
let pos2: Key;
let posB: Key;

interface Key {
  id: string;
  key: string;
  keyId: string;
}

type Body = Record<string, unknown>;

const errorCode = (r: { body: Body }) => (r.body.error as { code?: string } | undefined)?.code;

async function ok(c: Client, method: string, path: string, body?: unknown): Promise<Body> {
  const r = await c.req(method, path, body);
  expect(r.body.error).toBeUndefined();
  return r.body;
}

async function call(key: Key | string | null, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = {};
  if (key) headers.authorization = `Bearer ${typeof key === 'string' ? key : key.key}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(base + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  const isJson = res.headers.get('content-type')?.includes('json');
  return {
    status: res.status,
    headers: res.headers,
    text,
    body: (isJson && text ? JSON.parse(text) : {}) as Body,
  };
}

let next = 0;
/** A sale of two of the vatable item: 224.00. */
const sale = (over: object = {}) => ({
  posReference: `POS-${++next}`,
  lines: [{ productCode: 'API-1', qty: '2' }],
  expectedTotals: { totalAmountDue: '224.00', vatAmount: '24.00', vatableSales: '200.00' },
  ...over,
});

const issued = async (key: Key, body: object = sale()) => {
  const r = await call(key, 'POST', '/v1/invoices', body);
  expect(r.body.error).toBeUndefined();
  expect(r.status).toBe(201);
  return r.body as Body & { id: string; serialNo: string; posReference: string };
};

/** Key management asks for the password and a code again (step-up). */
const stepUp = (c: Client, user: TestUser) =>
  fresh(user).then((code) => ok(c, 'POST', '/api/auth/step-up', { password: PASSWORD, code }));

async function newKey(c: Client, branchId: string, extra: object = {}): Promise<Key> {
  const r = await c.req('POST', '/api/api-clients', {
    name: 'Front counter',
    branchId,
    actions: [
      'invoice.issue',
      'invoice.read',
      'invoice.pdf',
      'invoice.cancel',
      'memo.issue',
      'product.read',
    ],
    ...extra,
  });
  expect(r.body.error).toBeUndefined();
  return r.body as unknown as Key;
}

async function setUp(label: string): Promise<TestCompany> {
  const company = await makeCompany(label);
  await prisma.company.update({
    where: { id: company.id },
    data: { eisCertNumber: '00000007', acknowledgementCertNo: 'AC-TEST-7' },
  });
  return company;
}

const product = (c: Client, code = 'API-1') =>
  ok(c, 'POST', '/api/products', {
    code,
    description: 'API item',
    unit: 'pc',
    unitPrice: '112.00',
    priceIncludesVat: true,
    taxType: 'VATABLE',
    discountFlags: [],
  });

const series = (c: Client, branchId: string, docType: string, prefix: string) =>
  ok(c, 'POST', '/api/series', { branchId, docType, prefix, padding: 8, startNumber: 1 });

const invoiceCount = (companyId: string) => prisma.invoice.count({ where: { companyId } });

beforeAll(async () => {
  await startApp();
  A = await setUp('api-A');
  B = await setUp('api-B');
  adminUser = await makeUser('api-admin', [{ companyId: A.id, role: 'client_admin' }]);
  admin = await signIn(adminUser, A.id);
  const otherUser = await makeUser('api-other', [{ companyId: B.id, role: 'client_admin' }]);
  other = await signIn(otherUser, B.id);
  await product(admin);
  await product(other);
  await series(admin, A.branchId, 'CREDIT_MEMO', 'CM-');
  branch2 = (
    await ok(admin, 'POST', '/api/branches', {
      branchCode: '00001',
      name: 'Second branch',
      addressLine: '2 Test St.',
      city: 'Test City',
      province: 'Test Province',
      zip: '1000',
    })
  ).id as string;
  await series(admin, branch2, 'INVOICE', 'B2-');
  // Before the password and code are confirmed again, no key can be made.
  expect(errorCode(await admin.req('GET', '/api/api-clients'))).toBe('AUTH_STEP_UP_REQUIRED');
  await stepUp(admin, adminUser);
  await stepUp(other, otherUser);
  pos = await newKey(admin, A.branchId);
  pos2 = await newKey(admin, branch2);
  posB = await newKey(other, B.branchId);
});

afterAll(async () => {
  await stopApp();
});

describe('API keys', () => {
  it('show the key once and keep only its fingerprint', async () => {
    expect(pos.key).toMatch(/^eirs_live_[a-z0-9]{16}_[A-Za-z0-9_-]{43}$/);
    const listed = await admin.req('GET', '/api/api-clients');
    const text = JSON.stringify(listed.body);
    expect(text).toContain(pos.keyId);
    expect(text).not.toContain(pos.key.split('_')[3]);
    expect(text).not.toContain('secretHash');
    const logged = await prisma.auditLog.findMany({
      where: { companyId: A.id, action: 'apikey.create' },
    });
    expect(JSON.stringify(logged.map((l) => l.afterJson))).not.toContain(pos.key.split('_')[3]);
  });

  it('give one answer to a missing, unknown or wrong key, and ignore sign-in cookies', async () => {
    const wrongSecret = `${pos.key.slice(0, -4)}${pos.key.endsWith('AAAA') ? 'BBBB' : 'AAAA'}`;
    for (const key of [null, 'nonsense', `eirs_live_${'a'.repeat(16)}_${'b'.repeat(43)}`]) {
      const r = await call(key, 'GET', '/v1/status');
      expect([r.status, errorCode(r)]).toEqual([401, 'API_KEY_INVALID']);
    }
    expect(errorCode(await call(wrongSecret, 'GET', '/v1/status'))).toBe('API_KEY_INVALID');
    expect((await admin.req('GET', '/v1/status')).status).toBe(401);
    // And a key opens nothing on the screens' side.
    expect((await call(pos, 'GET', '/api/invoices')).status).toBe(401);
  });

  it('allow only their own actions', async () => {
    const reader = await newKey(admin, A.branchId, { actions: ['invoice.read'] });
    const r = await call(reader, 'POST', '/v1/invoices', sale());
    expect([r.status, errorCode(r)]).toEqual([403, 'ACTION_NOT_ALLOWED']);
  });

  it('can be limited to addresses', async () => {
    const far = await newKey(admin, A.branchId, { ipAllowlist: ['203.0.113.0/24'] });
    expect((await call(far, 'GET', '/v1/status')).status).toBe(401);
    const near = await newKey(admin, A.branchId, { ipAllowlist: ['127.0.0.1', '::1'] });
    expect((await call(near, 'GET', '/v1/status')).status).toBe(200);
    const bad = await admin.req('POST', '/api/api-clients', {
      name: 'x',
      branchId: A.branchId,
      actions: ['invoice.read'],
      ipAllowlist: ['0.0.0.0/0'],
    });
    expect([bad.status, errorCode(bad)]).toEqual([422, 'VALIDATION_FAILED']);
  });

  it('are limited in how often they may call', async () => {
    const slow = await newKey(admin, A.branchId, { rateLimitPerMin: 10 });
    for (let i = 0; i < 10; i++) {
      expect((await call(slow, 'GET', '/v1/status')).status).toBe(200);
    }
    const r = await call(slow, 'GET', '/v1/status');
    expect([r.status, errorCode(r)]).toEqual([429, 'RATE_LIMITED']);
    expect(Number(r.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it('rotate with an overlap, expire and can be revoked', async () => {
    const old = await newKey(admin, A.branchId);
    const fresh = (await ok(admin, 'POST', `/api/api-clients/${old.id}/rotate`)) as unknown as Key;
    expect((await call(old, 'GET', '/v1/status')).status).toBe(200);
    expect((await call(fresh, 'GET', '/v1/status')).status).toBe(200);
    const row = await prisma.apiClient.findUniqueOrThrow({ where: { id: old.id } });
    const overlap = (row.expiresAt.getTime() - Date.now()) / 86_400_000;
    expect(overlap).toBeGreaterThan(cfg.apiKeyOverlapDays - 1);
    expect(overlap).toBeLessThanOrEqual(cfg.apiKeyOverlapDays);

    await prisma.apiClient.update({
      where: { id: old.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect((await call(old, 'GET', '/v1/status')).status).toBe(401);

    expect((await admin.req('POST', `/api/api-clients/${fresh.id}/revoke`)).status).toBe(204);
    expect((await call(fresh, 'GET', '/v1/status')).status).toBe(401);
    // Another company's key cannot be touched.
    expect((await admin.req('POST', `/api/api-clients/${posB.id}/revoke`)).status).toBe(404);
  });

  it('are announced to the administrators once before they expire', async () => {
    const soon = await newKey(admin, A.branchId, { actions: ['invoice.read'] });
    await prisma.apiClient.update({
      where: { id: soon.id },
      data: { expiresAt: new Date(Date.now() + 3 * 86_400_000) },
    });
    const before = mailer.sent.length;
    await notifyExpiringKeys(prisma, mailer, cfg.appOrigin);
    const mine = mailer.sent.slice(before).filter((m) => m.to === adminUser.email);
    expect(mine.some((m) => m.text.includes(soon.keyId))).toBe(true);
    const after = mailer.sent.length;
    await notifyExpiringKeys(prisma, mailer, cfg.appOrigin);
    expect(mailer.sent.slice(after).some((m) => m.text.includes(soon.keyId))).toBe(false);
  });
});

describe('issuing through the API', () => {
  it('issues one invoice for a reference, however often it is sent', async () => {
    const body = sale({ customer: { name: 'Walk-in Buyer', tin: '123-456-789-000' } });
    const first = await issued(pos, body);
    expect(first).toMatchObject({
      status: 'issued',
      posReference: body.posReference,
      totals: { totalAmountDue: '224.00', vatAmount: '24.00', vatableSales: '200.00' },
    });
    expect(JSON.stringify(first)).not.toContain('123456789');

    const again = await call(pos, 'POST', '/v1/invoices', body);
    expect(again.status).toBe(200);
    expect(again.body.id).toBe(first.id);

    const changed = await call(pos, 'POST', '/v1/invoices', {
      ...body,
      lines: [{ productCode: 'API-1', qty: '1' }],
      expectedTotals: { totalAmountDue: '112.00' },
    });
    expect([changed.status, errorCode(changed)]).toEqual([409, 'DUPLICATE_REFERENCE_CONFLICT']);
    // Nor may another branch take the reference over.
    const elsewhere = await call(pos2, 'POST', '/v1/invoices', body);
    expect(errorCode(elsewhere)).toBe('DUPLICATE_REFERENCE_CONFLICT');

    const row = await prisma.invoice.findUniqueOrThrow({ where: { id: first.id } });
    expect(row).toMatchObject({ source: 'api', apiClientId: pos.id, createdBy: pos.id });
  });

  it('issues once when the same request arrives many times at once', async () => {
    const body = sale();
    const before = await invoiceCount(A.id);
    const results = await Promise.all(
      Array.from({ length: 10 }, () => call(pos, 'POST', '/v1/invoices', body)),
    );
    expect(results.map((r) => r.body.error).filter(Boolean)).toEqual([]);
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
    expect(await invoiceCount(A.id)).toBe(before + 1);
    // The losers' drafts are discarded, so nothing is left for someone to issue by mistake.
    const open = { companyId: A.id, status: 'draft' as const };
    expect(await prisma.invoiceDraft.count({ where: open })).toBe(0);
  });

  it('refuses totals that differ, and says which', async () => {
    const before = await invoiceCount(A.id);
    const r = await call(
      pos,
      'POST',
      '/v1/invoices',
      sale({ expectedTotals: { totalAmountDue: '224.02', vatAmount: '24.00' } }),
    );
    expect([r.status, errorCode(r)]).toEqual([422, 'TOTALS_MISMATCH']);
    expect((r.body.error as { totals: unknown }).totals).toEqual([
      { field: 'totalAmountDue', sent: '224.02', computed: '224.00' },
    ]);
    expect(await invoiceCount(A.id)).toBe(before);
    // One centavo is a rounding difference.
    await issued(pos, sale({ expectedTotals: { totalAmountDue: '224.01' } }));
  });

  it('never creates a product, and refuses fields it does not know', async () => {
    const unknown = await call(
      pos,
      'POST',
      '/v1/invoices',
      sale({ lines: [{ productCode: 'NOPE', qty: '1' }] }),
    );
    expect([unknown.status, errorCode(unknown)]).toEqual([422, 'UNKNOWN_PRODUCT']);
    expect(await prisma.product.count({ where: { companyId: A.id, code: 'NOPE' } })).toBe(0);
    for (const extra of [{ companyId: B.id }, { branchId: branch2 }, { totals: {} }]) {
      expect((await call(pos, 'POST', '/v1/invoices', sale(extra))).status).toBe(422);
    }
  });

  it('keeps the time of the sale, within limits', async () => {
    const soldAt = new Date(Date.now() - 86_400_000).toISOString();
    const r = await issued(pos, sale({ soldAt }));
    const row = await prisma.invoice.findUniqueOrThrow({ where: { id: r.id } });
    expect(manilaDate(row.saleAt)).toBe(manilaDate(new Date(soldAt)));
    for (const days of [-(cfg.posSaleMaxAgeDays + 1), 1]) {
      const bad = await call(
        pos,
        'POST',
        '/v1/invoices',
        sale({ soldAt: new Date(Date.now() + days * 86_400_000).toISOString() }),
      );
      expect([bad.status, errorCode(bad)]).toEqual([422, 'VALIDATION_FAILED']);
    }
  });

  it('takes a large sale but not an oversized request', async () => {
    const large = sale({ notes: 'x'.repeat(500), extra: 'y'.repeat(600_000) });
    // Read in full, then refused for the field it does not know.
    expect((await call(pos, 'POST', '/v1/invoices', large)).status).toBe(422);
    const huge = sale({ extra: 'y'.repeat(1_100_000) });
    expect((await call(pos, 'POST', '/v1/invoices', huge)).status).toBe(413);
    // The screens' own limit is smaller.
    const screen = await admin.req('POST', '/api/drafts', { notes: 'z'.repeat(300_000) });
    expect(screen.status).toBe(413);
  });
});

describe('reading, printing, cancelling and crediting', () => {
  let id: string;
  let reference: string;

  beforeAll(async () => {
    const r = await issued(pos);
    id = r.id;
    reference = r.posReference;
  });

  it('finds the invoice only for its own company and branch', async () => {
    expect((await call(pos, 'GET', `/v1/invoices?posReference=${reference}`)).body.id).toBe(id);
    expect((await call(pos, 'GET', `/v1/invoices/${id}`)).status).toBe(200);
    for (const stranger of [pos2, posB]) {
      for (const [method, path, body] of [
        ['GET', `/v1/invoices/${id}`, undefined],
        ['GET', `/v1/invoices?posReference=${reference}`, undefined],
        ['GET', `/v1/invoices/${id}/pdf`, undefined],
        ['POST', `/v1/invoices/${id}/cancel`, { reason: 'Not mine' }],
        [
          'POST',
          `/v1/invoices/${id}/memos`,
          {
            posReference: `R-${uuidv7()}`,
            reasonCode: 'RETURN',
            reason: 'Not mine',
            lines: [{ lineNo: 1, qty: '1' }],
          },
        ],
      ] as const) {
        const r = await call(stranger, method, path, body);
        expect(`${method} ${path} ${r.status}`).toBe(`${method} ${path} 404`);
      }
    }
  });

  it('gives the PDF, and counts the copies', async () => {
    const first = await call(pos, 'GET', `/v1/invoices/${id}/pdf`);
    expect(first.status).toBe(200);
    expect(first.headers.get('content-type')).toBe('application/pdf');
    expect(first.text.startsWith('%PDF')).toBe(true);
    await call(pos, 'GET', `/v1/invoices/${id}/pdf`);
    const downloads = await prisma.auditLog.findMany({
      where: { entityId: id, action: 'invoice.pdf' },
      orderBy: { seq: 'asc' },
    });
    expect(downloads.map((d) => (d.afterJson as { copy: string }).copy)).toEqual([
      'original',
      'reprint',
    ]);
    expect(downloads.every((d) => d.actorType === 'api_client')).toBe(true);
  });

  it('credits returned goods once for a reference', async () => {
    const body = {
      posReference: `RET-${reference}`,
      reasonCode: 'RETURN',
      reason: 'Returned at the counter',
      lines: [{ lineNo: 1, qty: '2' }],
    };
    const both = await Promise.all([
      call(pos, 'POST', `/v1/invoices/${id}/memos`, body),
      call(pos, 'POST', `/v1/invoices/${id}/memos`, body),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 201]);
    expect(both[0].body.id).toBe(both[1].body.id);
    expect(both[0].body.total).toBe('224.00');
    const changed = await call(pos, 'POST', `/v1/invoices/${id}/memos`, {
      ...body,
      lines: [{ lineNo: 1, qty: '1' }],
    });
    expect(errorCode(changed)).toBe('DUPLICATE_REFERENCE_CONFLICT');
  });

  it('cancels an invoice that has no memo, and the reports name the key', async () => {
    const one = await issued(pos);
    const r = await call(pos, 'POST', `/v1/invoices/${one.id}/cancel`, {
      reason: 'Rung up twice',
    });
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('cancelled');
    const again = await call(pos, 'POST', `/v1/invoices/${one.id}/cancel`, { reason: 'Again' });
    expect(errorCode(again)).toBe('DOCUMENT_ALREADY_CANCELLED');
    const today = manilaDate();
    const report = await admin.req('GET', `/api/reports/cancelled?from=${today}&to=${today}`);
    expect(JSON.stringify(report.body)).toContain('API key Front counter');
  });

  it('answers product and status questions', async () => {
    const p = await call(pos, 'GET', '/v1/products?code=API-1');
    expect(p.body).toMatchObject({ code: 'API-1', unitPrice: '112.00', taxType: 'VATABLE' });
    expect((await call(pos, 'GET', '/v1/products?code=NOPE')).status).toBe(404);
    const s = await call(pos, 'GET', '/v1/status');
    expect(s.body).toMatchObject({ environment: 'live', companyAccess: 'active' });
    const spec = await call(null, 'GET', '/v1/openapi.json');
    expect(spec.body.openapi).toBe('3.1.0');
  });

  it('only reads while the company is read-only, and keys can still be revoked', async () => {
    const doomed = await newKey(admin, A.branchId);
    await prisma.company.update({ where: { id: A.id }, data: { accessMode: 'read_only' } });
    try {
      const refused = await call(pos, 'POST', '/v1/invoices', sale());
      expect(errorCode(refused)).toBe('COMPANY_READ_ONLY');
      expect((await call(pos, 'GET', `/v1/invoices/${id}`)).status).toBe(200);
      expect((await admin.req('POST', `/api/api-clients/${doomed.id}/revoke`)).status).toBe(204);
    } finally {
      await prisma.company.update({ where: { id: A.id }, data: { accessMode: 'active' } });
    }
  });
});

describe('the test company', () => {
  let sandboxId: string;
  let testKey: Key;

  it('is made once, as a copy with its own numbers', async () => {
    const made = await ok(admin, 'POST', '/api/sandbox');
    sandboxId = made.companyId as string;
    expect(errorCode(await admin.req('POST', '/api/sandbox'))).toBe('CONFLICT');
    expect((await ok(admin, 'GET', '/api/sandbox')).sandbox).toMatchObject({
      companyId: sandboxId,
    });

    await ok(admin, 'POST', '/api/me/company', { companyId: sandboxId });
    await stepUp(admin, adminUser);
    expect(errorCode(await admin.req('POST', '/api/sandbox'))).toBe('CONFLICT');
    const me = await ok(admin, 'GET', '/api/me');
    const memberships = me.memberships as { companyId: string; sandbox: boolean }[];
    expect(memberships.find((m) => m.companyId === sandboxId)?.sandbox).toBe(true);
    expect(memberships.find((m) => m.companyId === A.id)?.sandbox).toBe(false);
  });

  it('takes test keys, which cannot touch the real company', async () => {
    const branches = (await admin.req('GET', '/api/branches')).body as unknown as {
      id: string;
      branchCode: string;
    }[];
    testKey = await newKey(admin, branches.find((b) => b.branchCode === '00000')!.id);
    expect(testKey.key).toMatch(/^eirs_test_/);
    expect((await call(testKey, 'GET', '/v1/status')).body.environment).toBe('test');

    const real = await invoiceCount(A.id);
    const r = await issued(testKey);
    expect(r.serialNo).toBe('T-INV-00000001');
    expect(await invoiceCount(A.id)).toBe(real);
    expect(await invoiceCount(sandboxId)).toBe(1);
    expect((await call(pos, 'GET', `/v1/invoices/${r.id}`)).status).toBe(404);
    // A live key prefixed as a test key, or the reverse, is not accepted.
    expect(
      (await call(testKey.key.replace('eirs_test_', 'eirs_live_'), 'GET', '/v1/status')).status,
    ).toBe(401);
    await ok(admin, 'POST', '/api/me/company', { companyId: A.id });
  });
});

describe('webhooks', () => {
  interface Hook {
    id: string;
    secret: string;
  }
  let hook: Hook;
  const url = 'https://pos.example.ph/eirs';

  const deliveries = async (c: Client, id: string) =>
    (await ok(c, 'GET', `/api/webhooks/${id}/deliveries`)) as unknown as {
      eventType: string;
      status: string;
    }[];

  it('refuse addresses inside this server or a private network', async () => {
    await stepUp(admin, adminUser);
    for (const bad of [
      'http://pos.example.ph/eirs',
      'https://localhost/eirs',
      'https://127.0.0.1/eirs',
      'https://169.254.169.254/latest',
      'https://192.168.1.10/eirs',
      'ftp://pos.example.ph/eirs',
    ]) {
      const r = await admin.req('POST', '/api/webhooks', {
        url: bad,
        events: ['invoice.cancelled'],
      });
      expect(`${bad} ${r.status}`).toBe(`${bad} 422`);
    }
    // The client's own network, once the administrator says so (a server at their site).
    const own = await ok(admin, 'POST', '/api/webhooks', {
      url: 'http://192.168.1.10/eirs',
      events: ['invoice.transmitted'],
      allowPrivateNetwork: true,
    });
    await ok(admin, 'PATCH', `/api/webhooks/${own.id as string}`, { status: 'disabled' });
  });

  it('show the secret once and store it encrypted', async () => {
    hook = (await ok(admin, 'POST', '/api/webhooks', {
      url,
      events: ['invoice.cancelled'],
    })) as unknown as Hook;
    expect(hook.secret).toMatch(/^whsec_/);
    expect(JSON.stringify((await admin.req('GET', '/api/webhooks')).body)).not.toContain('whsec_');
    const row = await prisma.webhook.findUniqueOrThrow({ where: { id: hook.id } });
    expect(Buffer.from(row.secretEnc).toString('latin1')).not.toContain(hook.secret);
  });

  it('queue a message when an invoice is cancelled, with IDs only', async () => {
    const sold = await issued(pos, sale({ customer: { name: 'Private Person' } }));
    await ok(admin, 'POST', `/api/invoices/${sold.id}/cancel`, { reason: 'Made-up mistake' });
    const [queued] = await prisma.webhookDelivery.findMany({ where: { webhookId: hook.id } });
    expect(queued).toMatchObject({ eventType: 'invoice.cancelled', status: 'pending' });
    expect(queued!.payload).toMatchObject({
      type: 'invoice.cancelled',
      data: { invoiceId: sold.id, posReference: sold.posReference, status: 'cancelled' },
    });
    expect(JSON.stringify(queued!.payload)).not.toContain('Private Person');
  });

  it('send a test message on request, and belong to their company only', async () => {
    expect((await admin.req('POST', `/api/webhooks/${hook.id}/test`)).status).toBe(202);
    expect((await deliveries(admin, hook.id)).map((d) => d.eventType)).toContain('webhook.test');
    for (const [method, path, body] of [
      ['GET', `/api/webhooks/${hook.id}/deliveries`, undefined],
      ['POST', `/api/webhooks/${hook.id}/test`, undefined],
      ['POST', `/api/webhooks/${hook.id}/secret`, undefined],
      ['PATCH', `/api/webhooks/${hook.id}`, { status: 'disabled' }],
    ] as const) {
      const r = await other.req(method, path, body);
      expect(`${method} ${path} ${r.status}`).toBe(`${method} ${path} 404`);
    }
  });
});
