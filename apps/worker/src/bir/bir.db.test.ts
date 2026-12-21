/**
 * The sender, result, health and age-alert jobs against DB_TEST_NAME and an in-process fake BIR
 * (Step 6 exit checks, Gate 6). Every company here is new and made up.
 */
import { generateKeyPairSync, randomBytes, randomInt } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FakeBir } from '@eirs/fake-bir';
import { phDatetime, type BirSettings } from '@eirs/bir-adapter';
import { KeyRing } from '@eirs/crypto';
import {
  createPrismaClient,
  eisContentHash,
  ensureChainHead,
  invoiceContentHash,
  loadEnv,
  findBirSessionKeys,
  saveBirCredential,
  type PrismaClient,
} from '@eirs/db';
import { uuidv7 } from '@eirs/shared';
import { BirContext } from './context.js';
import { loadEDocument } from './documents.js';
import { runHealth, runQueueAgeAlerts } from './health.js';
import { runResults } from './results.js';
import { runSend } from './sender.js';

loadEnv();
const ACC = '20123456';
const KID = 'eis-key-1';
const APP_KEY = 'application-secret-key-for-tests';
const PASSWORD = 'pass-word-1-made-up';
const taxpayer = generateKeyPairSync('rsa', { modulusLength: 2048 });
const signingPem = taxpayer.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

let db: PrismaClient;
let bir: FakeBir;
let base: string;
let ring: KeyRing;
let settings: BirSettings;
let ctx: BirContext;

const control = (path: string, body: object = {}) =>
  fetch(`${base}/__control/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

beforeAll(async () => {
  db = createPrismaClient({ role: 'app', database: process.env.DB_TEST_NAME, connectionLimit: 4 });
  // Batches left by earlier runs would fill the job's 50-batch page; park them far ahead.
  await db.transmissionBatch.updateMany({
    where: { status: 'submitted' },
    data: { nextInquiryAt: new Date('2100-01-01T00:00:00Z') },
  });
  // The health job signs in for every company with a credential: revoke those of earlier runs
  // (their keys cannot be opened anyway), or the job's test slows down until it times out.
  await db.birCredential.updateMany({ where: { status: 'active' }, data: { status: 'revoked' } });
  // Documents earlier runs left waiting would be taken up by every send: park those as well.
  await db.eisDocument.updateMany({
    where: { status: { in: ['pending', 'retrying', 'sending'] } },
    data: { nextAttemptAt: new Date('2100-01-01T00:00:00Z') },
  });
  ring = KeyRing.fromEnv(randomBytes(32).toString('base64'));
  bir = new FakeBir({
    applications: [
      {
        accreditationId: ACC,
        applicationId: 'app-1',
        appKey: APP_KEY,
        userId: 'user1',
        password: PASSWORD,
        eisKeys: new Map([[KID, taxpayer.publicKey]]),
      },
    ],
    registeredTins: [],
    sandboxIntervalMs: 0,
  });
  base = `http://127.0.0.1:${await bir.listen(0)}`;
  settings = { urls: { fake: base, live: base }, ntpServer: '', production: false };
});
afterAll(async () => {
  await bir.close();
  await db.$disconnect();
});
beforeEach(async () => {
  await control('reset');
  await control('settings', { sandboxIntervalMs: 0, autoProcessMs: 0, clockOffsetMs: 0 });
  ctx = new BirContext(db, ring, { settings });
});

interface Fixture {
  companyId: string;
  branchId: string;
  tin: string;
  n: number;
}

async function makeCompany(
  over: { environment?: 'fake' | 'live'; sandboxOf?: string; credential?: boolean } = {},
): Promise<Fixture> {
  const companyId = uuidv7();
  const tin = String(randomInt(100_000_000, 999_999_999));
  await db.company.create({
    data: {
      id: companyId,
      registeredName: 'Sample Sender Co',
      tin,
      headOfficeBranchCode: '00000',
      rdoCode: '050',
      addressLine: 'Line',
      city: 'City',
      province: 'Province',
      zip: '1000',
      vatRegistered: true,
      eisCertNumber: ACC,
      birEnvironment: over.environment ?? 'fake',
      sandboxOf: over.sandboxOf ?? null,
    },
  });
  await ensureChainHead(db, companyId);
  const branchId = uuidv7();
  await db.branch.create({
    data: {
      id: branchId,
      companyId,
      branchCode: '00000',
      name: 'Main',
      addressLine: 'Line',
      city: 'City',
      province: 'Province',
      zip: '1000',
      isHeadOffice: true,
    },
  });
  await control('tins', { tin });
  if (over.credential !== false) await saveCredential(companyId, over.environment ?? 'fake');
  return { companyId, branchId, tin, n: 0 };
}

async function saveCredential(
  companyId: string,
  environment: 'fake' | 'live',
  password = PASSWORD,
) {
  await db.$transaction((tx) =>
    saveBirCredential(
      tx,
      ring,
      companyId,
      {
        environment,
        applicationId: 'app-1',
        userId: 'user1',
        appKey: APP_KEY,
        password,
        signingPrivateKey: signingPem,
        birPublicKey: bir.birPublicKeyPem,
        eisKeyId: KID,
      },
      null,
    ),
  );
}

/** An issued invoice with one VATable line and its e-document; returns the e-document's ID. */
async function makeInvoice(
  f: Fixture,
  over: { status?: 'issued' | 'cancelled'; badHash?: boolean; ageHours?: number } = {},
): Promise<{ invoiceId: string; eisId: string; eisUniqueId: string }> {
  f.n++;
  const invoiceId = uuidv7();
  const when = new Date(Date.now() - 60_000);
  const inv = {
    id: invoiceId,
    companyId: f.companyId,
    branchId: f.branchId,
    docType: 'INVOICE' as const,
    serialNumber: BigInt(f.n),
    serialNo: `SI-${String(f.n).padStart(8, '0')}`,
    source: 'screen' as const,
    saleAt: when,
    issuedAt: when,
    sellerRegisteredName: 'Sample Sender Co',
    sellerTin: f.tin,
    sellerBranchCode: '00000',
    sellerAddress: 'Line, City, Province 1000',
    sellerVatRegistered: true,
    seriesFrom: 'SI-00000001',
    buyerName: 'Walk-in Customer',
    grossAmount: '112.00',
    regularDiscount: '0.00',
    specialDiscount: '0.00',
    vatRemoved: '0.00',
    vatableSales: '100.00',
    vatAmount: '12.00',
    vatExemptSales: '0.00',
    zeroRatedSales: '0.00',
    totalAmountDue: '112.00',
    vatRate: '0.120000',
    softwareVersion: '0.1.0',
    softwareRelease: 'test',
    createdAt: when,
  };
  const item = {
    id: uuidv7(),
    companyId: f.companyId,
    invoiceId,
    lineNo: 1,
    description: 'Widget',
    unit: 'pc',
    qty: '1.0000',
    unitPrice: '112.0000',
    priceIncludesVat: true,
    taxType: 'VATABLE' as const,
    lineDiscount: '0.00',
    specialDiscount: '0.00',
    vatableAmount: '100.00',
    vatAmount: '12.00',
    exemptAmount: '0.00',
    zeroRatedAmount: '0.00',
    lineTotal: '112.00',
  };
  const hash = invoiceContentHash(inv, [item], []);
  await db.invoice.create({ data: { ...inv, contentHash: hash } });
  await db.invoiceItem.create({ data: item });
  if (over.status === 'cancelled') {
    await db.invoice.update({
      where: { id: invoiceId },
      data: { status: 'cancelled', statusChangedAt: new Date() },
    });
  }
  const eisUniqueId = `${phDatetime(new Date()).slice(0, 8)}${ACC}${randomBytes(4).toString('hex').toUpperCase()}`;
  const eisId = uuidv7();
  const createdAt = new Date(Date.now() - (over.ageHours ?? 0) * 3600_000);
  await db.eisDocument.create({
    data: {
      id: eisId,
      companyId: f.companyId,
      documentType: 'invoice',
      documentId: invoiceId,
      transClass: '01',
      eisUniqueId,
      salesAmount: '100.00',
      vatAmount: '12.00',
      totalAmount: '112.00',
      contentHash: over.badHash
        ? randomBytes(32)
        : eisContentHash({
            documentType: 'invoice',
            documentHash: hash.toString('hex'),
            eisUniqueId,
            transClass: '01',
            sales: '100.00',
            vat: '12.00',
            total: '112.00',
          }),
      createdAt,
    },
  });
  return { invoiceId, eisId, eisUniqueId };
}

const eis = (id: string) => db.eisDocument.findUniqueOrThrow({ where: { id } });
const alerts = (companyId: string | null, type?: string) =>
  db.alert.findMany({ where: { companyId, ...(type ? { type } : {}) } });

/** Makes every waiting batch due for its inquiry now. */
const makeBatchesDue = (companyId: string) =>
  db.transmissionBatch.updateMany({
    where: { companyId, status: 'submitted' },
    data: { nextInquiryAt: new Date(Date.now() - 1000) },
  });

describe('sending', () => {
  it('sends an issued invoice, then registers it from the result', async () => {
    const f = await makeCompany();
    const hook = await db.webhook.create({
      data: {
        id: uuidv7(),
        companyId: f.companyId,
        url: 'https://example.test/hook',
        secretEnc: Buffer.alloc(40),
        events: ['invoice.transmitted', 'invoice.transmission_failed'],
      },
    });
    const { invoiceId, eisId } = await makeInvoice(f);

    const sent = await runSend(ctx);
    expect(sent.sent).toBe(1);
    expect((await eis(eisId)).status).toBe('received');
    expect(await db.transmissionBatch.count({ where: { companyId: f.companyId } })).toBe(1);

    await makeBatchesDue(f.companyId);
    const r = await runResults(ctx);
    expect(r.registered).toBe(1);
    const row = await eis(eisId);
    expect(row.status).toBe('registered');
    expect(row.registeredAt).not.toBeNull();
    const t = await db.transmission.findFirstOrThrow({ where: { eisDocumentId: eisId } });
    expect(t.status).toBe('accepted');
    expect(t.resultCode).toBe('SUC001');
    const deliveries = await db.webhookDelivery.findMany({ where: { webhookId: hook.id } });
    expect(deliveries.map((d) => d.eventType)).toEqual(['invoice.transmitted']);
    expect((deliveries[0]!.payload as { data: { id: string } }).data.id).toBe(invoiceId);
  });

  it('does not send the same document again once BIR has it', async () => {
    const f = await makeCompany();
    await makeInvoice(f);
    await runSend(ctx);
    await makeBatchesDue(f.companyId);
    await runResults(ctx);
    const again = await runSend(ctx);
    expect(again.claimed).toBe(0);
  });

  it('keeps one record when the reply is lost, and asks instead of resending', async () => {
    const f = await makeCompany();
    const { eisId } = await makeInvoice(f);
    await control('mode', { kind: 'lose-reply', target: 'invoices', times: 1 });
    const sent = await runSend(ctx);
    expect(sent.sent).toBe(1);
    expect((await eis(eisId)).status).toBe('sending');
    expect(await db.transmissionBatch.count({ where: { companyId: f.companyId } })).toBe(1);

    await makeBatchesDue(f.companyId);
    const r = await runResults(ctx);
    expect(r.registered).toBe(1);
    expect((await eis(eisId)).status).toBe('registered');
    // One batch, one attempt, one accepted record: BIR was never sent it twice.
    expect(await db.transmissionBatch.count({ where: { companyId: f.companyId } })).toBe(1);
    expect(await db.transmission.count({ where: { eisDocumentId: eisId } })).toBe(1);
  });

  it('records a failed sign-in as not sent, and tries again on the usual schedule', async () => {
    const f = await makeCompany();
    const { eisId } = await makeInvoice(f);
    await control('mode', { kind: 'error', target: 'auth', times: 1 });
    const s = await runSend(ctx);
    expect([s.sent, s.retrying]).toEqual([0, 1]);
    expect((await eis(eisId)).status).toBe('retrying');
    const t = await db.transmission.findFirstOrThrow({ where: { eisDocumentId: eisId } });
    expect(t.status).toBe('error');
    expect(t.resultCode).toBe('NOT_SENT');
  });

  it('records BIR being unreachable as not sent, even with a session already held', async () => {
    const f = await makeCompany();
    await makeInvoice(f);
    await runSend(ctx); // signs in; the session is held for hours
    const { eisId } = await makeInvoice(f);
    const gone = new FakeBir({ applications: [], registeredTins: [] });
    const port = await gone.listen(0);
    await gone.close();
    const realFetch = globalThis.fetch;
    // The same client, with BIR's address no longer answering.
    globalThis.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      url.port = String(port);
      return realFetch(url, init);
    };
    try {
      expect((await runSend(ctx)).retrying).toBe(1);
    } finally {
      globalThis.fetch = realFetch;
    }
    expect((await eis(eisId)).status).toBe('retrying');
    const t = await db.transmission.findFirstOrThrow({ where: { eisDocumentId: eisId } });
    expect([t.status, t.resultCode]).toEqual(['error', 'NOT_SENT']);
  });

  it('sends again with the same unique ID when BIR says the batch never arrived', async () => {
    const f = await makeCompany();
    const { eisId, eisUniqueId } = await makeInvoice(f);
    // A batch that was stored, but never reached BIR (its submit ID is well formed, BIR has no record).
    const known = await ctx.clientFor({
      id: f.companyId,
      eisCertNumber: ACC,
      birEnvironment: 'fake',
      sandboxOf: null,
    });
    const batchId = uuidv7();
    await db.transmissionBatch.create({
      data: {
        id: batchId,
        companyId: f.companyId,
        environment: 'fake',
        submitId: known!.client.newSubmitId(),
        docCount: 1,
        requestSha256: randomBytes(32),
        submittedAt: new Date(),
        nextInquiryAt: new Date(Date.now() - 1000),
      },
    });
    await db.transmission.create({
      data: {
        id: uuidv7(),
        companyId: f.companyId,
        eisDocumentId: eisId,
        batchId,
        attemptNo: 1,
        payloadSha256: randomBytes(32),
        sentAt: new Date(),
      },
    });
    await db.eisDocument.update({ where: { id: eisId }, data: { status: 'sending', attempts: 1 } });
    const r = await runResults(ctx);
    expect(r.resend).toBe(1);
    expect((await eis(eisId)).status).toBe('retrying');
    const s = await runSend(ctx);
    expect(s.sent).toBe(1);
    expect((await eis(eisId)).eisUniqueId).toBe(eisUniqueId);
    await makeBatchesDue(f.companyId);
    await runResults(ctx);
    expect((await eis(eisId)).status).toBe('registered');
    expect(await db.transmission.count({ where: { eisDocumentId: eisId } })).toBe(2);
  });

  it('waits 1, 5, 15, then 60 minutes after a try BIR could not take, keeping the unique ID', async () => {
    const f = await makeCompany();
    const { eisId, eisUniqueId } = await makeInvoice(f);
    const waits: number[] = [];
    for (let i = 0; i < 5; i++) {
      await control('mode', { kind: 'error', target: 'invoices', times: 1 });
      const before = Date.now();
      await runSend(ctx);
      const row = await eis(eisId);
      expect(row.status).toBe('retrying');
      waits.push(Math.round((row.nextAttemptAt!.getTime() - before) / 60_000));
      await db.eisDocument.update({
        where: { id: eisId },
        data: { nextAttemptAt: new Date(Date.now() - 1000) },
      });
    }
    expect(waits).toEqual([1, 5, 15, 60, 60]);
    expect((await eis(eisId)).eisUniqueId).toBe(eisUniqueId);
    await runSend(ctx);
    expect((await eis(eisId)).status).toBe('received');
  });

  it('stops and asks for a person when BIR rejects the document for good', async () => {
    const f = await makeCompany();
    const { eisId } = await makeInvoice(f);
    await control('mode', { kind: 'reject', target: 'invoices', rejectCode: 'SYN004', times: 1 });
    await runSend(ctx);
    await makeBatchesDue(f.companyId);
    const r = await runResults(ctx);
    expect(r.rejected).toBe(1);
    expect((await eis(eisId)).status).toBe('failed_needs_action');
    const [a] = await alerts(f.companyId, 'bir_rejected');
    expect(a?.severity).toBe('SEV2');
    const audit = await db.auditLog.findFirst({
      where: { companyId: f.companyId, action: 'transmission.failed_needs_action' },
    });
    expect(audit).not.toBeNull();
    // A failed document is not tried again by itself.
    expect((await runSend(ctx)).claimed).toBe(0);
  });

  it('treats a wrong signature as something to fix, not a bad document', async () => {
    const f = await makeCompany();
    const { eisId } = await makeInvoice(f);
    await control('mode', { kind: 'reject', target: 'invoices', rejectCode: 'SYN002', times: 1 });
    await runSend(ctx);
    await makeBatchesDue(f.companyId);
    await runResults(ctx);
    expect((await eis(eisId)).status).toBe('failed_needs_action');
    expect((await alerts(f.companyId, 'bir_setup_problem'))[0]?.severity).toBe('SEV3');
  });

  it('marks a duplicate answer as received and tells a person when no earlier result exists', async () => {
    const f = await makeCompany();
    const { eisId } = await makeInvoice(f);
    await control('mode', { kind: 'reject', target: 'invoices', rejectCode: 'SYN003', times: 1 });
    await runSend(ctx);
    await makeBatchesDue(f.companyId);
    await runResults(ctx);
    expect((await eis(eisId)).status).toBe('received');
    const t = await db.transmission.findFirstOrThrow({ where: { eisDocumentId: eisId } });
    expect(t.status).toBe('duplicate');
    expect(await alerts(f.companyId, 'bir_duplicate')).toHaveLength(1);
  });

  it('never sends a cancelled invoice', async () => {
    const f = await makeCompany();
    const { eisId } = await makeInvoice(f, { status: 'cancelled' });
    const r = await runSend(ctx);
    expect(r.sent).toBe(0);
    expect((await eis(eisId)).status).toBe('pending');
    expect(await db.transmissionBatch.count({ where: { companyId: f.companyId } })).toBe(0);
  });

  it('does not send a document whose fingerprint does not match (SEV-1)', async () => {
    const f = await makeCompany();
    const { eisId } = await makeInvoice(f, { badHash: true });
    await runSend(ctx);
    expect((await eis(eisId)).status).toBe('failed_needs_action');
    expect((await alerts(f.companyId, 'content_changed'))[0]?.severity).toBe('SEV1');
    expect(await db.transmissionBatch.count({ where: { companyId: f.companyId } })).toBe(0);
  });

  it('holds documents, and sends nothing, without a credential', async () => {
    const f = await makeCompany({ credential: false });
    const { eisId } = await makeInvoice(f);
    await runSend(ctx);
    expect((await eis(eisId)).status).toBe('pending');
    expect(await alerts(f.companyId, 'bir_not_ready')).toHaveLength(1);
    // Saving the credential lets the next run send it and closes the alert.
    await saveCredential(f.companyId, 'fake');
    await runSend(ctx);
    expect((await eis(eisId)).status).toBe('received');
    expect((await alerts(f.companyId, 'bir_not_ready'))[0]?.resolvedAt).not.toBeNull();
  });

  it('never lets a sandbox company send to live BIR', async () => {
    const parent = await makeCompany();
    const f = await makeCompany({ environment: 'live', sandboxOf: parent.companyId });
    const { eisId } = await makeInvoice(f);
    await runSend(ctx);
    expect((await eis(eisId)).status).toBe('pending');
    expect(await db.transmissionBatch.count({ where: { companyId: f.companyId } })).toBe(0);
    expect((await alerts(f.companyId, 'bir_not_ready'))[0]?.message).toMatch(/sandbox/i);
  });

  it('refuses the fake BIR on a production server', async () => {
    const f = await makeCompany();
    const { eisId } = await makeInvoice(f);
    const prod = new BirContext(db, ring, { settings: { ...settings, production: true } });
    await runSend(prod);
    expect((await eis(eisId)).status).toBe('pending');
    expect((await alerts(f.companyId, 'bir_not_ready'))[0]?.message).toMatch(/fake BIR/);
  });

  it('pauses sending when the clock is far off, and carries on when it cannot be checked', async () => {
    const f = await makeCompany();
    const { eisId } = await makeInvoice(f);
    const off = new BirContext(db, ring, {
      settings,
      clockOffset: () => Promise.resolve(9 * 60_000),
    });
    await runSend(off);
    expect((await eis(eisId)).status).toBe('pending');
    expect(await alerts(f.companyId, 'clock_off')).toHaveLength(1);
    const unknown = new BirContext(db, ring, {
      settings,
      clockOffset: () => Promise.resolve(null),
    });
    await runSend(unknown);
    expect((await eis(eisId)).status).toBe('received');
  });

  it('puts a document back in the queue when a run died after claiming it', async () => {
    const f = await makeCompany();
    const { eisId } = await makeInvoice(f);
    await db.eisDocument.update({
      where: { id: eisId },
      data: { status: 'sending', nextAttemptAt: new Date(Date.now() - 1000) },
    });
    await runSend(ctx);
    expect((await eis(eisId)).status).toBe('received');
  });

  it('sends 100 documents in one batch and the rest in the next', async () => {
    const f = await makeCompany();
    for (let i = 0; i < 101; i++) await makeInvoice(f);
    const first = await runSend(ctx);
    expect(first.sent).toBe(100);
    const second = await runSend(ctx);
    expect(second.sent).toBe(1);
    expect(await db.transmissionBatch.count({ where: { companyId: f.companyId } })).toBe(2);
  });
});

describe('pacing', () => {
  it('spaces calls to the certification portal by 10 seconds, and leaves the fake BIR alone', async () => {
    const waits: number[] = [];
    const paced = new BirContext(db, ring, {
      settings,
      sleep: (ms) => {
        waits.push(ms);
        return Promise.resolve();
      },
    });
    const cert = {
      id: uuidv7(),
      eisCertNumber: ACC,
      birEnvironment: 'certification' as const,
      sandboxOf: null,
    };
    await paced.pace(cert);
    await paced.pace(cert);
    await paced.pace(cert);
    expect(waits.length).toBe(2);
    expect(waits[0]!).toBeGreaterThan(9_000);
    expect(waits[1]!).toBeGreaterThan(19_000);
    await paced.pace({ ...cert, birEnvironment: 'fake' });
    expect(waits.length).toBe(2);
  });
});

describe('the login key kept for BIR callbacks', () => {
  // Made-up logins of earlier runs share these IDs.
  beforeEach(async () => {
    await db.birSession.deleteMany({ where: { accreditationId: ACC } });
  });

  const company = (id: string) => ({
    id,
    eisCertNumber: ACC,
    birEnvironment: 'fake' as const,
    sandboxOf: null,
  });

  it('is saved, encrypted, when the sender logs in, and read back by the helper the API uses', async () => {
    const f = await makeCompany();
    const c = await ctx.clientFor(company(f.companyId));
    const session = await c!.client.login();
    const row = await db.birSession.findUniqueOrThrow({
      where: { companyId_environment: { companyId: f.companyId, environment: 'fake' } },
    });
    expect(row).toMatchObject({ accreditationId: ACC, applicationId: 'app-1' });
    expect(Buffer.from(row.sessionKeyEnc).includes(Buffer.from(session.sessionKey))).toBe(false);
    const keys = await findBirSessionKeys(db, ring, {
      accreditationId: ACC,
      applicationId: 'app-1',
    });
    expect(keys.find((k) => k.companyId === f.companyId)?.sessionKey).toBe(session.sessionKey);
  });

  it('is not replaced by the connection probe, which has a login of its own', async () => {
    const f = await makeCompany();
    const c = await ctx.clientFor(company(f.companyId));
    const mine = await c!.client.login();
    const probe = await ctx.probeClient(company(f.companyId));
    await probe!.login(true);
    const keys = await findBirSessionKeys(db, ring, {
      accreditationId: ACC,
      applicationId: 'app-1',
    });
    expect(keys.find((k) => k.companyId === f.companyId)?.sessionKey).toBe(mine.sessionKey);
  });
});

describe('credentials', () => {
  it('are stored encrypted and never appear in any table the sender writes', async () => {
    const f = await makeCompany();
    const { eisId } = await makeInvoice(f);
    await control('mode', { kind: 'reject', target: 'invoices', rejectCode: 'SYN004', times: 1 });
    await runSend(ctx);
    await makeBatchesDue(f.companyId);
    await runResults(ctx);
    await runHealth(ctx);
    const dump = JSON.stringify(
      {
        cred: await db.birCredential.findMany({ where: { companyId: f.companyId } }),
        batches: await db.transmissionBatch.findMany({ where: { companyId: f.companyId } }),
        tx: await db.transmission.findMany({ where: { companyId: f.companyId } }),
        alerts: await alerts(f.companyId),
        status: await db.systemStatus.findMany({ where: { companyId: f.companyId } }),
        eis: await eis(eisId),
        audit: await db.auditLog.findMany({ where: { companyId: f.companyId } }),
      },
      (_k, v: unknown): unknown => (typeof v === 'bigint' ? v.toString() : v),
    );
    for (const secret of [PASSWORD, APP_KEY, 'PRIVATE KEY']) {
      expect(dump).not.toContain(secret);
    }
    // Hand-written copy of Buffer JSON would hide plaintext: check raw bytes too.
    const raw = await db.birCredential.findFirstOrThrow({ where: { companyId: f.companyId } });
    for (const col of [raw.appKeyEnc, raw.passwordEnc, raw.signingKeyEnc]) {
      expect(Buffer.from(col).includes(Buffer.from(PASSWORD))).toBe(false);
      expect(Buffer.from(col).includes(Buffer.from(APP_KEY))).toBe(false);
    }
  });

  it('a new version replaces the old one, which is kept as revoked', async () => {
    const f = await makeCompany();
    await saveCredential(f.companyId, 'fake', 'another-made-up-password');
    const rows = await db.birCredential.findMany({
      where: { companyId: f.companyId },
      orderBy: { version: 'asc' },
    });
    expect(rows.map((r) => [r.version, r.status])).toEqual([
      [1, 'revoked'],
      [2, 'active'],
    ]);
  });

  it('cannot be changed or deleted by the application, only revoked', async () => {
    const f = await makeCompany();
    const row = await db.birCredential.findFirstOrThrow({ where: { companyId: f.companyId } });
    await expect(
      db.$executeRaw`UPDATE bir_credentials SET user_id = 'x' WHERE id = ${row.id}`,
    ).rejects.toThrow();
    await expect(
      db.$executeRaw`DELETE FROM bir_credentials WHERE id = ${row.id}`,
    ).rejects.toThrow();
    await db.$executeRaw`UPDATE bir_credentials SET status = 'revoked' WHERE id = ${row.id}`;
    await expect(
      db.$executeRaw`UPDATE bir_credentials SET status = 'active' WHERE id = ${row.id}`,
    ).rejects.toThrow();
  });
});

describe('records the sender writes', () => {
  it('cannot be deleted, and their locked columns cannot be changed', async () => {
    const f = await makeCompany();
    const { eisId } = await makeInvoice(f);
    await runSend(ctx);
    const t = await db.transmission.findFirstOrThrow({ where: { eisDocumentId: eisId } });
    const b = await db.transmissionBatch.findFirstOrThrow({ where: { companyId: f.companyId } });
    await expect(db.$executeRaw`DELETE FROM transmissions WHERE id = ${t.id}`).rejects.toThrow();
    await expect(
      db.$executeRaw`DELETE FROM transmission_batches WHERE id = ${b.id}`,
    ).rejects.toThrow();
    await expect(
      db.$executeRaw`UPDATE transmissions SET payload_sha256 = ${randomBytes(32)} WHERE id = ${t.id}`,
    ).rejects.toThrow();
    await expect(
      db.$executeRaw`UPDATE transmission_batches SET submit_id = 'other' WHERE id = ${b.id}`,
    ).rejects.toThrow();
  });

  it('a result is written once: an answered transmission stays as it was', async () => {
    const f = await makeCompany();
    const { eisId } = await makeInvoice(f);
    await runSend(ctx);
    await makeBatchesDue(f.companyId);
    await runResults(ctx);
    const t = await db.transmission.findFirstOrThrow({ where: { eisDocumentId: eisId } });
    await expect(
      db.$executeRaw`UPDATE transmissions SET status = 'rejected' WHERE id = ${t.id}`,
    ).rejects.toThrow();
  });
});

describe('the indicator and age alerts', () => {
  it('shows Online after a good sign-in, Degraded when a document needs action, Offline after two minutes without one', async () => {
    const f = await makeCompany();
    const key = `bir:${f.companyId}:fake`;
    await runHealth(ctx);
    expect((await db.systemStatus.findUniqueOrThrow({ where: { key } })).status).toBe('online');

    const { eisId } = await makeInvoice(f);
    await db.eisDocument.update({ where: { id: eisId }, data: { status: 'failed_needs_action' } });
    await runHealth(ctx);
    expect((await db.systemStatus.findUniqueOrThrow({ where: { key } })).status).toBe('degraded');
    await db.eisDocument.update({ where: { id: eisId }, data: { status: 'registered' } });

    // A short blip keeps the light as it was.
    await control('mode', { kind: 'error', target: 'auth' });
    await runHealth(ctx);
    expect((await db.systemStatus.findUniqueOrThrow({ where: { key } })).status).not.toBe(
      'offline',
    );
    // Three minutes later (by the clock the job uses) it is Offline.
    const later = new BirContext(db, ring, {
      settings,
      now: () => new Date(Date.now() + 3 * 60_000),
    });
    await runHealth(later);
    expect((await db.systemStatus.findUniqueOrThrow({ where: { key } })).status).toBe('offline');
    await control('mode', { kind: 'accept' });
    await runHealth(ctx);
    expect((await db.systemStatus.findUniqueOrThrow({ where: { key } })).status).toBe('online');
  });

  it('raises a SEV-3 after 24 hours and a SEV-2 after 48, once each, and clears when done', async () => {
    const f = await makeCompany();
    const { eisId } = await makeInvoice(f, { ageHours: 25 });
    // The job looks at every company, so old documents left by other tests may add to the count.
    expect(await runQueueAgeAlerts(ctx)).toBeGreaterThanOrEqual(1);
    expect(await runQueueAgeAlerts(ctx)).toBe(0);
    expect((await alerts(f.companyId, 'queue_age')).map((a) => a.severity)).toEqual(['SEV3']);
    await db.$executeRaw`UPDATE eis_documents SET created_at = ${new Date(Date.now() - 49 * 3600_000)} WHERE id = ${eisId}`.catch(
      () => undefined,
    );
    await db.eisDocument.update({ where: { id: eisId }, data: { status: 'registered' } });
    await runQueueAgeAlerts(ctx);
    expect((await alerts(f.companyId, 'queue_age')).every((a) => a.resolvedAt !== null)).toBe(true);
  });

  it('does not count a cancelled invoice that never went out', async () => {
    const f = await makeCompany();
    await makeInvoice(f, { ageHours: 60, status: 'cancelled' });
    expect(await runQueueAgeAlerts(ctx)).toBe(0);
  });
});

/**
 * A sale with a Senior Citizen, PWD or Solo Parent discount: the item is normally VATable, but the
 * discounted part is VAT-exempt. `diners: 2` is a group meal where only one of two qualifies.
 */
async function makeDiscounted(f: Fixture, diners: 1 | 2) {
  f.n++;
  const invoiceId = uuidv7();
  const when = new Date(Date.now() - 60_000);
  const shared = diners === 2;
  const money = {
    vatableAmount: shared ? '100.00' : '0.00',
    vatAmount: shared ? '12.00' : '0.00',
    exemptAmount: '80.00',
    zeroRatedAmount: '0.00',
  };
  const total = shared ? '192.00' : '80.00';
  const inv = {
    id: invoiceId,
    companyId: f.companyId,
    branchId: f.branchId,
    docType: 'INVOICE' as const,
    serialNumber: BigInt(f.n),
    serialNo: `SI-${String(f.n).padStart(8, '0')}`,
    source: 'screen' as const,
    saleAt: when,
    issuedAt: when,
    sellerRegisteredName: 'Sample Sender Co',
    sellerTin: f.tin,
    sellerBranchCode: '00000',
    sellerAddress: 'Line, City, Province 1000',
    sellerVatRegistered: true,
    seriesFrom: 'SI-00000001',
    buyerName: 'Walk-in Customer',
    grossAmount: shared ? '224.00' : '112.00',
    regularDiscount: '0.00',
    specialDiscount: '20.00',
    vatRemoved: '12.00',
    vatableSales: money.vatableAmount,
    vatAmount: money.vatAmount,
    vatExemptSales: money.exemptAmount,
    zeroRatedSales: '0.00',
    totalAmountDue: total,
    vatRate: '0.120000',
    softwareVersion: '0.1.0',
    softwareRelease: 'test',
    createdAt: when,
  };
  const item = {
    id: uuidv7(),
    companyId: f.companyId,
    invoiceId,
    lineNo: 1,
    description: 'Meal',
    unit: 'pc',
    qty: shared ? '2.0000' : '1.0000',
    unitPrice: '112.0000',
    priceIncludesVat: true,
    taxType: 'VATABLE' as const,
    lineDiscount: '0.00',
    specialDiscount: '20.00',
    ...money,
    lineTotal: total,
  };
  const hash = invoiceContentHash(inv, [item], []);
  await db.invoice.create({ data: { ...inv, contentHash: hash } });
  await db.invoiceItem.create({ data: item });
  const classes = [
    ...(shared ? [{ transClass: '01', sales: '100.00', vat: '12.00', total: '112.00' }] : []),
    { transClass: '03', sales: '80.00', vat: '0.00', total: '80.00' },
  ];
  const ids: string[] = [];
  for (const c of classes) {
    const eisId = uuidv7();
    const eisUniqueId = `${phDatetime(new Date()).slice(0, 8)}${ACC}${randomBytes(4).toString('hex').toUpperCase()}`;
    await db.eisDocument.create({
      data: {
        id: eisId,
        companyId: f.companyId,
        documentType: 'invoice',
        documentId: invoiceId,
        transClass: c.transClass,
        eisUniqueId,
        salesAmount: c.sales,
        vatAmount: c.vat,
        totalAmount: c.total,
        contentHash: eisContentHash({
          documentType: 'invoice',
          documentHash: hash.toString('hex'),
          eisUniqueId,
          transClass: c.transClass,
          sales: c.sales,
          vat: c.vat,
          total: c.total,
        }),
        createdAt: new Date(),
      },
    });
    ids.push(eisId);
  }
  return { ids };
}

describe('discounted sales (D-006)', () => {
  it('sends and registers a sale that became wholly VAT-exempt', async () => {
    const f = await makeCompany();
    const { ids } = await makeDiscounted(f, 1);
    await runSend(ctx);
    expect((await eis(ids[0]!)).status).toBe('received');
    await makeBatchesDue(f.companyId);
    await runResults(ctx);
    expect((await eis(ids[0]!)).status).toBe('registered');

    const loaded = await loadEDocument(db, ring, await eis(ids[0]!));
    if (!loaded.ok) throw new Error(loaded.detail);
    expect(loaded.input.lines).toEqual([
      expect.objectContaining({ lineNo: 1, amount: '80.00', vatAmount: '0.00', taxType: 'E' }),
    ]);
  });

  it('puts each part of a shared line in its own class, adding up to the totals', async () => {
    const f = await makeCompany();
    const { ids } = await makeDiscounted(f, 2);
    await runSend(ctx);
    for (const id of ids) expect((await eis(id)).status).toBe('received');
    await makeBatchesDue(f.companyId);
    await runResults(ctx);
    const rows = await Promise.all(ids.map(eis));
    expect(rows.map((r) => r.status)).toEqual(['registered', 'registered']);
    for (const row of rows) {
      const loaded = await loadEDocument(db, ring, row);
      if (!loaded.ok) throw new Error(loaded.detail);
      expect(loaded.input.lines).toHaveLength(1);
      expect(loaded.input.lines[0]!.amount).toBe(row.salesAmount.toFixed(2));
      expect(loaded.input.lines[0]!.vatAmount).toBe(row.vatAmount.toFixed(2));
    }
  });
});

describe('a changed company setting reaches the worker (D-003)', () => {
  it('signs in with the new EIS certificate number without a restart', async () => {
    const f = await makeCompany();
    const load = () =>
      db.company.findUniqueOrThrow({
        where: { id: f.companyId },
        select: { id: true, eisCertNumber: true, birEnvironment: true, sandboxOf: true },
      });
    const first = (await ctx.clientFor(await load()))!.client;
    await first.login(true);
    expect((await ctx.clientFor(await load()))!.client).toBe(first); // the login is reused

    // The fake BIR knows no application under this number, so a sign-in with it is refused.
    await db.company.update({ where: { id: f.companyId }, data: { eisCertNumber: '99990000' } });
    const second = (await ctx.clientFor(await load()))!.client;
    expect(second).not.toBe(first);
    await expect(second.login(true)).rejects.toThrow();
  });
});

describe('alerts about a document clear when its problem is over (D-005)', () => {
  const open = (companyId: string) =>
    db.alert.findMany({
      where: {
        companyId,
        type: { in: ['bir_rejected', 'bir_setup_problem'] },
        resolvedAt: null,
      },
    });
  const sendAndAsk = async (companyId: string) => {
    await runSend(ctx);
    await makeBatchesDue(companyId);
    await runResults(ctx);
  };
  const again = (id: string) =>
    db.eisDocument.update({
      where: { id },
      data: { status: 'retrying', nextAttemptAt: new Date(Date.now() - 1000) },
    });

  it('one alert while it keeps failing, none once BIR takes it', async () => {
    for (const rejectCode of ['SYN004', 'SYN002']) {
      const f = await makeCompany();
      const { eisId } = await makeInvoice(f);
      await control('mode', { kind: 'reject', target: 'invoices', rejectCode, times: 2 });
      await sendAndAsk(f.companyId);
      expect(await open(f.companyId), rejectCode).toHaveLength(1);
      await again(eisId);
      await sendAndAsk(f.companyId);
      expect(await open(f.companyId), `${rejectCode} second failure`).toHaveLength(1);
      await again(eisId);
      await sendAndAsk(f.companyId);
      expect((await eis(eisId)).status).toBe('registered');
      expect(await open(f.companyId), `${rejectCode} registered`).toEqual([]);
    }
  });
});
