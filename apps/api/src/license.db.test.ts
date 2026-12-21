/**
 * The licence of a client-installed server against DB_TEST_NAME (SEC-MA-3): a lapse stops new
 * documents and nothing else; only our signature counts. Keys and data are made up.
 */
import { generateKeyPairSync } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signLicense, type LicenseData } from '@eirs/crypto';
import { LicenseService } from './common/license.service.js';
import {
  app,
  base,
  type Client,
  fresh,
  makeCompany,
  makeUser,
  PASSWORD,
  prisma,
  run,
  signIn,
  startApp,
  stopApp,
  type TestCompany,
  type TestUser,
} from './testing/harness.js';

const ours = generateKeyPairSync('ed25519');
const theirs = generateKeyPairSync('ed25519');
const DAY = 86_400_000;

let A: TestCompany;
let adminUser: TestUser;
let admin: Client;
let apiKey: string;

const license = (over: Partial<LicenseData> = {}, key = ours.privateKey) =>
  signLicense(key, {
    licenseId: `LIC-${run}`,
    customer: 'Sample Trading Corporation',
    plan: 'standard',
    maxBranches: 1_000_000,
    issuedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 30 * DAY).toISOString(),
    ...over,
  });

const load = (text: string) => admin.req('POST', '/api/license', { license: text });
const status = async () => (await admin.req('GET', '/api/license')).body.status;
const newCustomer = () =>
  admin.req('POST', '/api/customers', { category: 'business', name: 'A Buyer' });
const newBranch = (code: string) =>
  admin.req('POST', '/api/branches', {
    branchCode: code,
    name: `Branch ${code}`,
    addressLine: '1 Test St.',
    city: 'Test City',
    province: 'Test Province',
    zip: '1000',
  });

/** Sets what the daily check would have recorded, then forgets the cached answer. */
async function record(data: { lastCheckOkAt?: Date | null; refusedAt?: Date | null }) {
  const row = await prisma.license.findFirstOrThrow({ orderBy: { id: 'desc' } });
  await prisma.license.update({ where: { id: row.id }, data });
  app.get(LicenseService).forget();
}

beforeAll(async () => {
  await startApp({
    mode: 'A',
    licensePublicKey: ours.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    installationId: `install-${run}`,
  });
  A = await makeCompany('lic');
  adminUser = await makeUser('lic-admin', [{ companyId: A.id, role: 'client_admin' }]);
  admin = await signIn(adminUser, A.id);
  // Left over from an earlier run it is signed by another key, so it counts for nothing.
  expect((await load(license())).status).toBe(204);
  const stepUp = await admin.req('POST', '/api/auth/step-up', {
    password: PASSWORD,
    code: await fresh(adminUser),
  });
  expect(stepUp.status).toBe(204);
  const key = await admin.req('POST', '/api/api-clients', {
    name: 'POS',
    branchId: A.branchId,
    actions: ['invoice.issue', 'product.read'],
  });
  apiKey = String(key.body.key);
});

afterAll(stopApp);

const callApi = (method: string, path: string, body?: unknown) =>
  fetch(base + path, {
    method,
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).then(async (r) => ({ status: r.status, body: (await r.json()) as Record<string, unknown> }));

describe('licence', () => {
  it('a genuine, current file lets the company work', async () => {
    const shown = await admin.req('GET', '/api/license');
    expect(shown.body).toMatchObject({
      enforced: true,
      status: 'valid',
      installationId: `install-${run}`,
      customer: 'Sample Trading Corporation',
    });
    expect((await newCustomer()).status).toBe(201);
  });

  it('refuses a file we did not sign, a changed one and another installation’s', async () => {
    const changed = license().split('.');
    changed[1] = Buffer.from(
      Buffer.from(changed[1]!, 'base64url').toString().replace('standard', 'premium'),
    ).toString('base64url');
    for (const bad of [
      license({}, theirs.privateKey),
      changed.join('.'),
      license({ installationId: 'someone-else' }),
      'EIRS1.not.a-license-at-all',
    ]) {
      const r = await load(bad);
      expect(r.status).toBe(403);
      expect(r.body).toMatchObject({ error: { code: 'LICENSE_INVALID' } });
    }
    expect(await status()).toBe('valid');
  });

  it('stays usable for a while after expiry if our server could not be reached', async () => {
    await load(license({ expiresAt: new Date(Date.now() - DAY).toISOString() }));
    expect(await status()).toBe('grace');
    expect((await newCustomer()).status).toBe(201);
    await record({ lastCheckOkAt: new Date(Date.now() - 31 * DAY) });
    expect(await status()).toBe('lapsed');
  });

  it('gives no new grace for loading an old file again', async () => {
    const old = license({ expiresAt: new Date(Date.now() - 40 * DAY).toISOString() });
    expect((await load(old)).status).toBe(204);
    expect(await status()).toBe('lapsed');

    const recent = license({ expiresAt: new Date(Date.now() - DAY).toISOString() });
    await load(recent);
    await record({ refusedAt: new Date() });
    await load(recent);
    expect(await status()).toBe('lapsed');
    await load(license());
  });

  it('gives no grace when the server answered that it will not renew', async () => {
    await load(license({ expiresAt: new Date(Date.now() - DAY).toISOString() }));
    await record({ refusedAt: new Date() });
    expect(await status()).toBe('lapsed');
  });

  it('a lapse stops new documents and changes, and nothing else', async () => {
    expect(await status()).toBe('lapsed');
    const write = await newCustomer();
    expect(write.status).toBe(409);
    expect(write.body).toMatchObject({ error: { code: 'COMPANY_READ_ONLY' } });
    const issue = await callApi('POST', '/v1/invoices', {
      posReference: 'L-1',
      lines: [{ productCode: 'X', qty: '1' }],
      expectedTotals: { totalAmountDue: '1.00' },
    });
    expect(issue.body).toMatchObject({ error: { code: 'COMPANY_READ_ONLY' } });

    expect((await admin.req('GET', '/api/customers')).status).toBe(200);
    expect((await callApi('GET', '/v1/status')).body).toMatchObject({
      companyAccess: 'read_only',
    });
    const me = await admin.req('GET', '/api/me');
    expect(me.body.memberships).toMatchObject([{ accessMode: 'read_only' }]);
    // The record itself is untouched: renewing brings everything back.
    const company = await prisma.company.findUniqueOrThrow({ where: { id: A.id } });
    expect(company.accessMode).toBe('active');
    expect((await load(license())).status).toBe(204);
    expect((await newCustomer()).status).toBe(201);
  });

  it('limits the number of branches', async () => {
    const now = await prisma.branch.count({ where: { company: { sandboxOf: null } } });
    await load(license({ maxBranches: now + 1 }));
    expect((await newBranch('00001')).status).toBe(201);
    const over = await newBranch('00002');
    expect(over.body).toMatchObject({ error: { code: 'LICENSE_INVALID' } });

    // A test copy of the company is not held by the limit.
    const copy = await makeCompany('lic-copy');
    await prisma.company.update({ where: { id: copy.id }, data: { sandboxOf: A.id } });
    const user = await makeUser('lic-copy-admin', [{ companyId: copy.id, role: 'client_admin' }]);
    const inCopy = await signIn(user, copy.id);
    const added = await inCopy.req('POST', '/api/branches', {
      branchCode: '00001',
      name: 'Test branch',
      addressLine: '1 Sample Street',
      city: 'Makati',
      province: 'Metro Manila',
      zip: '1200',
    });
    expect(added.body.error).toBeUndefined();
    await load(license());
  });
});
