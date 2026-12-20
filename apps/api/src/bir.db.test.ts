/**
 * The BIR settings, the connection light, the transmission list and alerts, through the real API
 * against DB_TEST_NAME and an in-process fake BIR (Step 6 exit checks). All data is made up.
 */
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeBir } from '@eirs/fake-bir';
import { loadBirCredential } from '@eirs/db';
import { uuidv7 } from '@eirs/shared';
import {
  cfg,
  type Client,
  fresh,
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

const ACC = '20123456';
const KID = 'eis-key-1';
const APP_KEY = 'application-secret-key-for-tests';
const BIR_PASSWORD = 'bir-password-made-up-1';
const taxpayer = generateKeyPairSync('rsa', { modulusLength: 2048 });
const signingPem = taxpayer.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

let bir: FakeBir;
let A: TestCompany;
let B: TestCompany;
let admin: Client;
let adminUser: TestUser;
let encoder: Client;
let auditor: Client;
let other: Client;
let otherUser: TestUser;

const stepUp = async (c: Client, u: TestUser) => {
  const r = await c.req('POST', '/api/auth/step-up', { password: PASSWORD, code: await fresh(u) });
  expect(r.status).toBe(204);
};
const errorCode = (r: { body: Record<string, unknown> }) =>
  (r.body.error as { code?: string } | undefined)?.code;

const credential = (over: object = {}) => ({
  environment: 'fake',
  applicationId: 'app-1',
  userId: 'user1',
  appKey: APP_KEY,
  password: BIR_PASSWORD,
  signingPrivateKey: signingPem,
  birPublicKey: bir.birPublicKeyPem,
  eisKeyId: KID,
  ...over,
});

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
  const url = `http://127.0.0.1:${await bir.listen(0)}`;
  await startApp({
    bir: { urls: { fake: url }, ntpServer: '', production: false },
    birTestCooldownMs: 0,
  });
  A = await makeCompany('bir-A');
  B = await makeCompany('bir-B');
  await prisma.company.update({ where: { id: A.id }, data: { eisCertNumber: ACC } });
  adminUser = await makeUser('bir-admin', [{ companyId: A.id, role: 'client_admin' }]);
  const encoderUser = await makeUser('bir-encoder', [{ companyId: A.id, role: 'encoder' }]);
  const auditorUser = await makeUser('bir-auditor', [{ companyId: A.id, role: 'auditor' }]);
  otherUser = await makeUser('bir-other', [{ companyId: B.id, role: 'client_admin' }]);
  admin = await signIn(adminUser, A.id);
  encoder = await signIn(encoderUser, A.id);
  auditor = await signIn(auditorUser, A.id);
  other = await signIn(otherUser, B.id);
});
afterAll(async () => {
  await bir.close();
  await stopApp();
});

describe('BIR credentials', () => {
  it('are only for people who manage BIR, and ask for a fresh password and code', async () => {
    expect(errorCode(await encoder.req('GET', '/api/bir/credentials'))).toBe('PERMISSION_DENIED');
    expect(errorCode(await auditor.req('PUT', '/api/bir/credentials', credential()))).toBe(
      'PERMISSION_DENIED',
    );
    // The admin has the permission but has not confirmed the password and code yet.
    expect(errorCode(await admin.req('PUT', '/api/bir/credentials', credential()))).toBe(
      'AUTH_STEP_UP_REQUIRED',
    );
  });

  it('are saved encrypted, shown without their values, and kept out of the audit trail', async () => {
    await stepUp(admin, adminUser);
    const put = await admin.req('PUT', '/api/bir/credentials', credential());
    expect(put.status).toBe(200);
    expect(put.body.version).toBe(1);
    expect(JSON.stringify(put.body)).not.toContain(BIR_PASSWORD);

    const get = await admin.req('GET', '/api/bir/credentials');
    expect(get.status).toBe(200);
    const text = JSON.stringify(get.body);
    for (const secret of [BIR_PASSWORD, APP_KEY, 'PRIVATE KEY']) expect(text).not.toContain(secret);
    expect((get.body.credentials as { secretsSet: boolean }[])[0]?.secretsSet).toBe(true);
    // Result calls from BIR are off unless switched on; the screen says where to point BIR if on.
    expect(get.body.callback).toEqual({
      enabled: false,
      url: 'http://localhost:5173/api/v1/receive_invoice_result',
    });

    const raw = await prisma.birCredential.findFirstOrThrow({ where: { companyId: A.id } });
    for (const col of [raw.appKeyEnc, raw.passwordEnc, raw.signingKeyEnc]) {
      expect(Buffer.from(col).includes(Buffer.from(BIR_PASSWORD))).toBe(false);
      expect(Buffer.from(col).includes(Buffer.from('PRIVATE KEY'))).toBe(false);
    }
    const back = await loadBirCredential(prisma, cfg.fieldKeys, A.id, 'fake');
    expect(back?.password).toBe(BIR_PASSWORD);
    expect(back?.signingPrivateKey).toBe(signingPem.trim());

    const audit = await prisma.auditLog.findMany({ where: { companyId: A.id } });
    const trail = JSON.stringify(audit, (_k, v: unknown): unknown =>
      typeof v === 'bigint' ? v.toString() : v,
    );
    for (const secret of [BIR_PASSWORD, APP_KEY, 'PRIVATE KEY'])
      expect(trail).not.toContain(secret);
    expect(audit.some((a) => a.action === 'bir.credentials_saved')).toBe(true);
  });

  it('refuse a weak or unreadable signing key', async () => {
    const weak = generateKeyPairSync('rsa', { modulusLength: 1024 })
      .privateKey.export({ type: 'pkcs8', format: 'pem' })
      .toString();
    for (const key of [weak, 'not a key']) {
      const r = await admin.req(
        'PUT',
        '/api/bir/credentials',
        credential({ signingPrivateKey: key }),
      );
      expect(errorCode(r)).toBe('VALIDATION_FAILED');
    }
  });

  it('a second save makes version 2 and keeps version 1 as revoked', async () => {
    const r = await admin.req('PUT', '/api/bir/credentials', credential());
    expect(r.body.version).toBe(2);
    const rows = await prisma.birCredential.findMany({
      where: { companyId: A.id, environment: 'fake' },
      orderBy: { version: 'asc' },
    });
    expect(rows.map((x) => x.status)).toEqual(['revoked', 'active']);
  });

  it('are not visible to another company', async () => {
    await stepUp(other, otherUser);
    const r = await other.req('GET', '/api/bir/credentials');
    expect(r.status).toBe(200);
    expect(r.body.credentials).toEqual([]);
  });
});

describe('connection test', () => {
  it('signs in to the fake BIR with the saved credentials', async () => {
    const r = await admin.req('POST', '/api/bir/test-connection', {});
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
  });

  it('says what failed without repeating the password', async () => {
    await admin.req(
      'PUT',
      '/api/bir/credentials',
      credential({ password: 'wrong-password-made-up' }),
    );
    const r = await admin.req('POST', '/api/bir/test-connection', {});
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(false);
    expect(JSON.stringify(r.body)).not.toContain('wrong-password-made-up');
    await admin.req('PUT', '/api/bir/credentials', credential());
  });

  it('is limited to one test every few seconds', async () => {
    cfg.birTestCooldownMs = 60_000;
    try {
      await admin.req('POST', '/api/bir/test-connection', {});
      expect(errorCode(await admin.req('POST', '/api/bir/test-connection', {}))).toBe(
        'RATE_LIMITED',
      );
    } finally {
      cfg.birTestCooldownMs = 0;
    }
  });
});

describe('switching environment', () => {
  it('needs saved credentials for the target environment', async () => {
    const r = await admin.req('POST', '/api/bir/environment', { environment: 'certification' });
    expect(errorCode(r)).toBe('VALIDATION_FAILED');
  });

  it('needs the EIS certificate number', async () => {
    await stepUp(other, otherUser);
    expect(
      errorCode(await other.req('POST', '/api/bir/environment', { environment: 'certification' })),
    ).toBe('VALIDATION_FAILED');
  });

  it('is refused while documents are waiting, and allowed when the queue is clear; audited', async () => {
    await admin.req('PUT', '/api/bir/credentials', credential({ environment: 'certification' }));
    const eisId = await eisDoc(A.id, 'pending');
    expect(
      errorCode(await admin.req('POST', '/api/bir/environment', { environment: 'certification' })),
    ).toBe('CONFLICT');
    await prisma.eisDocument.update({ where: { id: eisId }, data: { status: 'registered' } });
    const ok = await admin.req('POST', '/api/bir/environment', { environment: 'certification' });
    expect(ok.status).toBe(200);
    expect((await prisma.company.findUniqueOrThrow({ where: { id: A.id } })).birEnvironment).toBe(
      'certification',
    );
    expect(
      await prisma.auditLog.count({
        where: { companyId: A.id, action: 'bir.environment_changed' },
      }),
    ).toBe(1);
    await admin.req('POST', '/api/bir/environment', { environment: 'fake' });
  });

  it('never lets a sandbox company go live', async () => {
    const S = await makeCompany('bir-sandbox');
    await prisma.company.update({
      where: { id: S.id },
      data: { sandboxOf: A.id, eisCertNumber: ACC },
    });
    const u = await makeUser('bir-sbx-admin', [{ companyId: S.id, role: 'client_admin' }]);
    const c = await signIn(u, S.id);
    await stepUp(c, u);
    await c.req('PUT', '/api/bir/credentials', credential({ environment: 'live' }));
    const r = await c.req('POST', '/api/bir/environment', { environment: 'live' });
    expect(errorCode(r)).toBe('VALIDATION_FAILED');
    expect((await prisma.company.findUniqueOrThrow({ where: { id: S.id } })).birEnvironment).toBe(
      'fake',
    );
    const meta = await c.req('GET', '/api/bir/credentials');
    expect(meta.body.allowedEnvironments).not.toContain('live');
  });
});

describe('the light and the list', () => {
  it('shows not set up, then what the worker wrote, and offline when it has stopped', async () => {
    const C = await makeCompany('bir-light');
    const u = await makeUser('bir-light-admin', [{ companyId: C.id, role: 'client_admin' }]);
    const c = await signIn(u, C.id);
    expect((await c.req('GET', '/api/status')).body.status).toBe('not_set_up');

    const key = `bir:${C.id}:fake`;
    await prisma.systemStatus.create({
      data: { key, companyId: C.id, status: 'online', lastOkAt: new Date(), updatedAt: new Date() },
    });
    await eisDoc(C.id, 'retrying');
    await eisDoc(C.id, 'failed_needs_action');
    const s = (await c.req('GET', '/api/status')).body;
    expect(s.status).toBe('online');
    expect(s.waiting).toBe(1);
    expect(s.failed).toBe(1);

    await prisma.systemStatus.update({
      where: { key },
      data: { updatedAt: new Date(Date.now() - 5 * 60_000) },
    });
    expect((await c.req('GET', '/api/status')).body.status).toBe('offline');
  });

  it("lists what has not been registered, and only this company's", async () => {
    const mine = await eisDoc(A.id, 'failed_needs_action');
    const theirs = await eisDoc(B.id, 'failed_needs_action');
    const r = await auditor.req('GET', '/api/transmissions');
    expect(r.status).toBe(200);
    const ids = (r.body.items as { id: string }[]).map((i) => i.id);
    expect(ids).toContain(mine);
    expect(ids).not.toContain(theirs);
  });

  it('retries a document that needs action, once, and records who did it', async () => {
    const id = await eisDoc(A.id, 'failed_needs_action');
    expect(errorCode(await auditor.req('POST', `/api/transmissions/${id}/retry`))).toBe(
      'PERMISSION_DENIED',
    );
    const r = await admin.req('POST', `/api/transmissions/${id}/retry`);
    expect(r.status).toBe(200);
    const row = await prisma.eisDocument.findUniqueOrThrow({ where: { id } });
    expect(row.status).toBe('retrying');
    expect(
      await prisma.auditLog.count({ where: { entityId: id, action: 'transmission.retry' } }),
    ).toBe(1);
    expect(errorCode(await admin.req('POST', `/api/transmissions/${id}/retry`))).toBe('CONFLICT');
  });

  it("will not retry another company's document", async () => {
    const id = await eisDoc(B.id, 'failed_needs_action');
    expect(errorCode(await admin.req('POST', `/api/transmissions/${id}/retry`))).toBe('NOT_FOUND');
  });

  it('lists alerts and lets the right people acknowledge them, audited', async () => {
    const id = uuidv7();
    await prisma.alert.create({
      data: {
        id,
        companyId: A.id,
        type: 'queue_age',
        severity: 'SEV3',
        message: 'Made-up alert',
        dedupeKey: `test:${id}`,
        createdAt: new Date(),
      },
    });
    const list = await auditor.req('GET', '/api/alerts');
    expect((list.body as unknown as { id: string }[]).some((a) => a.id === id)).toBe(true);
    expect(errorCode(await auditor.req('POST', `/api/alerts/${id}/acknowledge`))).toBe(
      'PERMISSION_DENIED',
    );
    expect(errorCode(await other.req('POST', `/api/alerts/${id}/acknowledge`))).toBe('NOT_FOUND');
    expect((await admin.req('POST', `/api/alerts/${id}/acknowledge`)).status).toBe(200);
    const row = await prisma.alert.findUniqueOrThrow({ where: { id } });
    expect(row.acknowledgedBy).toBe(adminUser.id);
    expect(
      await prisma.auditLog.count({ where: { entityId: id, action: 'alert.acknowledge' } }),
    ).toBe(1);
  });
});

describe('a document BIR holds for over 3 days', () => {
  async function received(ageHours: number): Promise<string> {
    const id = await eisDoc(A.id, 'received');
    const batchId = uuidv7();
    await prisma.transmissionBatch.create({
      data: {
        id: batchId,
        companyId: A.id,
        environment: 'fake',
        submitId: `S${randomBytes(8).toString('hex')}`,
        docCount: 1,
        requestSha256: randomBytes(32),
        submittedAt: new Date(Date.now() - ageHours * 3600_000),
        nextInquiryAt: new Date(),
      },
    });
    await prisma.transmission.create({
      data: {
        id: uuidv7(),
        companyId: A.id,
        eisDocumentId: id,
        batchId,
        attemptNo: 1,
        payloadSha256: randomBytes(32),
        sentAt: new Date(),
      },
    });
    return id;
  }

  it('cannot be sent again before 72 hours', async () => {
    const id = await received(10);
    expect(errorCode(await admin.req('POST', `/api/transmissions/${id}/retry`))).toBe('CONFLICT');
    expect((await prisma.eisDocument.findUniqueOrThrow({ where: { id } })).status).toBe('received');
  });

  it('can be sent again after 72 hours, with its batch given up and the try recorded', async () => {
    const id = await received(80);
    const r = await admin.req('POST', `/api/transmissions/${id}/retry`);
    expect(r.status).toBe(200);
    expect((await prisma.eisDocument.findUniqueOrThrow({ where: { id } })).status).toBe('retrying');
    const t = await prisma.transmission.findFirstOrThrow({ where: { eisDocumentId: id } });
    expect([t.status, t.resultCode]).toEqual(['unknown', 'ABANDONED']);
    const b = await prisma.transmissionBatch.findFirstOrThrow({ where: { id: t.batchId! } });
    expect(b.status).toBe('failed');
  });
});

describe('server alerts', () => {
  it("are shown to a client at its own site, never in the subscription service, and never another company's", async () => {
    const id = uuidv7();
    await prisma.alert.create({
      data: {
        id,
        companyId: null,
        type: 'backup_problem',
        severity: 'SEV2',
        message: 'Made-up server alert',
        dedupeKey: `srv:${id}`,
        createdAt: new Date(),
      },
    });
    const mine = uuidv7();
    await prisma.alert.create({
      data: {
        id: mine,
        companyId: B.id,
        type: 'queue_age',
        severity: 'SEV3',
        message: 'Other company',
        dedupeKey: `oth:${mine}`,
        createdAt: new Date(),
      },
    });
    const ids = async () =>
      ((await admin.req('GET', '/api/alerts')).body as unknown as { id: string }[]).map(
        (a) => a.id,
      );
    expect(await ids()).toContain(id);
    expect(await ids()).not.toContain(mine);
    expect((await admin.req('POST', `/api/alerts/${id}/acknowledge`)).status).toBe(200);
    cfg.mode = 'B';
    try {
      expect(await ids()).not.toContain(id);
    } finally {
      cfg.mode = 'A';
    }
  });
});

/** A waiting or finished e-document with no invoice behind it (the list only needs the row). */
async function eisDoc(companyId: string, status: string): Promise<string> {
  const id = uuidv7();
  await prisma.eisDocument.create({
    data: {
      id,
      companyId,
      documentType: 'invoice',
      documentId: uuidv7(),
      transClass: '01',
      eisUniqueId: `20261217${ACC}${randomBytes(4).toString('hex').toUpperCase()}`,
      salesAmount: '100.00',
      vatAmount: '12.00',
      totalAmount: '112.00',
      contentHash: randomBytes(32),
      status: status as never,
      createdAt: new Date(),
    },
  });
  return id;
}
