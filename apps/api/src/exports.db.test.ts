/**
 * The full export against DB_TEST_NAME (Step 8 exit check: a client can take all its data):
 * complete, checksummed, readable without EIRS, holding nobody else's data and no secrets,
 * encrypted while kept and gone after 7 days. All data is made up.
 */
/* eslint-disable security/detect-non-literal-fs-filename -- the temporary folder of this test */
import { createHash, randomBytes } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { canonicalJson } from '@eirs/crypto';
import { SCOPED_MODELS } from '@eirs/db';
import { uuidv7 } from '@eirs/shared';
import { SESSION_COOKIE } from './common/cookies.js';
import { ExportService } from './modules/exports/export.service.js';
import { HEX_COLUMNS, isSearchIndex, NOT_EXPORTED, TABLES } from './modules/exports/tables.js';
import {
  app,
  base,
  cfg,
  type Client,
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
let B: TestCompany;
let adminUser: TestUser;
let encoderUser: TestUser;
let admin: Client;
let exportId: string;
let zip: Map<string, Buffer>;
let serial: string;
let otherSerialName: string;

const stepUp = async (c: Client, u: TestUser) => {
  const r = await c.req('POST', '/api/auth/step-up', { password: PASSWORD, code: await fresh(u) });
  expect(r.status).toBe(204);
};

/** Enough of the ZIP format to read what yazl writes: the central directory, then each file. */
function unzip(b: Buffer): Map<string, Buffer> {
  const end = b.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = b.readUInt16LE(end + 10);
  let at = b.readUInt32LE(end + 16);
  const files = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    const method = b.readUInt16LE(at + 10);
    const size = b.readUInt32LE(at + 20);
    const nameLength = b.readUInt16LE(at + 28);
    const skip = nameLength + b.readUInt16LE(at + 30) + b.readUInt16LE(at + 32);
    const local = b.readUInt32LE(at + 42);
    const name = b.subarray(at + 46, at + 46 + nameLength).toString();
    const start = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
    const data = b.subarray(start, start + size);
    files.set(name, method === 8 ? inflateRawSync(data) : Buffer.from(data));
    at += 46 + skip;
  }
  return files;
}

async function download(c: Client, id: string) {
  const res = await fetch(`${base}/api/exports/${id}/file`, {
    headers: { cookie: `${SESSION_COOKIE}=${c.cookie!}` },
  });
  return { status: res.status, bytes: Buffer.from(await res.arrayBuffer()) };
}

const rows = (name: string) =>
  JSON.parse(zip.get(`data/${name}.json`)!.toString()) as Record<string, string | null>[];

async function waitFor(c: Client, id: string) {
  for (let i = 0; i < 100; i++) {
    const list = (await c.req('GET', '/api/exports')).body as unknown as {
      id: string;
      status: string;
      note: string | null;
    }[];
    const job = list.find((j) => j.id === id)!;
    if (job.status === 'ready' || job.status === 'failed') return job;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('the export did not finish');
}

/** What the worker leaves behind once a company's e-documents have gone to BIR. */
async function sentToBir(companyId: string) {
  const doc = await prisma.eisDocument.findFirstOrThrow({ where: { companyId } });
  const batchId = uuidv7();
  await prisma.transmissionBatch.create({
    data: {
      id: batchId,
      companyId,
      environment: 'fake',
      submitId: `EXP${randomBytes(8).toString('hex')}`,
      docCount: 1,
      requestSha256: randomBytes(32),
      submittedAt: new Date(),
      // Far ahead, so no other test's worker asks about it.
      nextInquiryAt: new Date('2100-01-01T00:00:00Z'),
    },
  });
  await prisma.transmission.create({
    data: {
      id: uuidv7(),
      companyId,
      eisDocumentId: doc.id,
      batchId,
      attemptNo: 1,
      payloadSha256: randomBytes(32),
      sentAt: new Date(),
    },
  });
}

async function company(label: string) {
  const c = await makeCompany(label);
  const u = await makeUser(`${label}-admin`, [{ companyId: c.id, role: 'client_admin' }]);
  const client = await signIn(u, c.id);
  await prisma.company.update({
    where: { id: c.id },
    data: { eisCertNumber: '00000001', acknowledgementCertNo: 'AC-TEST' },
  });
  const product = await client.req('POST', '/api/products', {
    code: 'EXP-1',
    description: `${label} coffee`,
    unit: 'bag',
    unitPrice: '112',
    priceIncludesVat: true,
    taxType: 'VATABLE',
    discountFlags: ['sc_pwd_general'],
  });
  expect(product.body.error).toBeUndefined();
  const rules = (await client.req('GET', '/api/tax/discount-rules')).body as unknown as {
    id: string;
    category: string;
    system: boolean;
  }[];
  const sc = rules.find((r) => r.system && r.category === 'SC')!;
  // A system default: once approved in this test database, approving again is refused.
  await client.req('POST', `/api/tax/discount-rules/${sc.id}/approve`, {});
  const draft = await client.req('POST', '/api/drafts', {
    branchId: c.branchId,
    buyerName: `${label} Buyer Corporation`,
    buyerAddress: '2 Buyer St.',
    buyerTin: label === 'exa' ? '222333444' : '555666777',
    lines: [{ productId: product.body.id, qty: '2' }],
    claims: [
      {
        category: 'SC',
        idType: 'OSCA ID',
        idNumber: `${label}-SC-9`,
        holderName: `${label} Senior Holder`,
        lineNos: [1],
      },
    ],
  });
  expect(draft.body.error).toBeUndefined();
  const issued = await client.req('POST', `/api/drafts/${String(draft.body.id)}/issue`, {});
  expect(issued.body.error).toBeUndefined();
  const invoice = await prisma.invoice.findFirstOrThrow({ where: { companyId: c.id } });
  return { company: c, user: u, client, serial: invoice.serialNo };
}

beforeAll(async () => {
  await startApp();
  const a = await company('exa');
  A = a.company;
  adminUser = a.user;
  admin = a.client;
  serial = a.serial;
  const b = await company('exb');
  B = b.company;
  otherSerialName = 'exb Buyer Corporation';
  encoderUser = await makeUser('exa-encoder', [{ companyId: A.id, role: 'encoder' }]);
  await sentToBir(A.id);
  // A draft that was never issued, with a buyer TIN and a discount claim.
  const product = await prisma.product.findFirstOrThrow({ where: { companyId: A.id } });
  const saved = await admin.req('POST', '/api/drafts', {
    branchId: A.branchId,
    buyerName: 'Kept Draft Buyer',
    buyerTin: '333444555',
    lines: [{ productId: product.id, qty: '1' }],
    claims: [
      {
        category: 'SC',
        idType: 'OSCA ID',
        idNumber: 'DRAFT-SC-1',
        holderName: 'Draft Holder',
        lineNos: [1],
      },
    ],
  });
  expect(saved.body.error).toBeUndefined();
}, 60_000);

afterAll(stopApp);

describe('full export', () => {
  it('has a rule for every binary column, so a sent document cannot break it', async () => {
    const rows = await prisma.$queryRaw<{ t: string; c: string }[]>`
      SELECT table_name AS t, column_name AS c FROM information_schema.columns
      WHERE table_schema = DATABASE() AND data_type IN
        ('binary', 'varbinary', 'blob', 'mediumblob', 'longblob', 'tinyblob')`;
    const unhandled: string[] = [];
    for (const spec of TABLES) {
      for (const r of rows.filter((x) => String(x.t) === spec.name)) {
        const column = String(r.c);
        if (spec.omit?.includes(column) || isSearchIndex(column)) continue;
        if (spec.columns && !spec.columns.includes(column)) continue;
        if (column.endsWith('_enc') || HEX_COLUMNS.has(column)) continue;
        unhandled.push(`${spec.name}.${column}`);
      }
    }
    expect(unhandled).toEqual([]);
  });

  it('covers every company table, or says why not', () => {
    const covered = new Set([...TABLES.map((t) => t.model), ...Object.keys(NOT_EXPORTED)]);
    expect([...SCOPED_MODELS].filter((m) => !covered.has(m))).toEqual([]);
  });

  it('is for the client admin, with step-up', async () => {
    const encoder = await signIn(encoderUser, A.id);
    await stepUp(encoder, encoderUser);
    expect((await encoder.req('POST', '/api/exports', {})).status).toBe(403);
    const fresh2 = await signIn(adminUser, A.id);
    const r = await fresh2.req('POST', '/api/exports', {});
    expect(r.body).toMatchObject({ error: { code: 'AUTH_STEP_UP_REQUIRED' } });
  });

  it('is made in the background and announced to the administrators', async () => {
    await stepUp(admin, adminUser);
    mailer.sent.length = 0;
    const r = await admin.req('POST', '/api/exports', {});
    expect(r.status).toBe(202);
    exportId = String(r.body.id);
    expect(mailer.sent.map((m) => m.to)).toEqual([adminUser.email]);
    const job = await waitFor(admin, exportId);
    expect(job).toMatchObject({ status: 'ready', note: null });
  });

  it('is encrypted where it is kept', async () => {
    const dir = join(cfg.documentsDir, 'exports', A.id);
    expect(await readdir(dir)).toEqual([`${exportId}.bin`]);
    const stored = await readFile(join(dir, `${exportId}.bin`));
    expect(stored.subarray(0, 6).toString()).toBe('EIRSF1');
    expect(stored.includes('manifest.json')).toBe(false);
  });

  it('downloads, matches its fingerprints, and every file matches the manifest', async () => {
    const r = await download(admin, exportId);
    expect(r.status).toBe(200);
    const job = await prisma.exportJob.findUniqueOrThrow({ where: { id: exportId } });
    const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
    expect(sha(r.bytes)).toBe(Buffer.from(job.zipSha256!).toString('hex'));
    expect(job.downloadedAt).not.toBeNull();
    zip = unzip(r.bytes);
    const manifest = JSON.parse(zip.get('manifest.json')!.toString()) as {
      files: { path: string; sha256: string }[];
      counts: Record<string, number>;
      problems: string[];
    };
    expect(manifest.problems).toEqual([]);
    expect(manifest.files.map((f) => f.path).sort()).toEqual(
      [...zip.keys()].filter((p) => p !== 'manifest.json').sort(),
    );
    for (const f of manifest.files) expect(sha(zip.get(f.path)!), f.path).toBe(f.sha256);
    expect(manifest.counts).toMatchObject({ invoices: 1, companies: 1, products: 1 });
  });

  it('holds the data in the clear, with documents, reports and a dictionary', () => {
    expect(rows('invoice_discount_claims')[0]).toMatchObject({
      holder_name: 'exa Senior Holder',
      id_number: 'exa-SC-9',
    });
    expect(rows('invoices')[0]).toMatchObject({ serial_no: serial, buyer_tin: '222333444' });
    expect(zip.get('data/invoices.csv')!.toString()).toContain(serial);
    const pdfs = [...zip.keys()].filter((p) => p.startsWith('documents/invoices/'));
    expect(pdfs).toHaveLength(1);
    expect(zip.get(pdfs[0]!)!.subarray(0, 4).toString()).toBe('%PDF');
    const year = new Date().getUTCFullYear();
    expect(zip.has(`reports/${year}/sales-book.xlsx`)).toBe(true);
    expect(zip.has(`reports/${year}/sc-sales.pdf`)).toBe(true);
    expect(zip.get('data/field-dictionary.csv')!.toString()).toContain('invoices,buyer_tin,');
  });

  it('holds nobody else’s data and no secrets', () => {
    const all = [...zip.entries()]
      .filter(([p]) => p.startsWith('data/'))
      .map(([, b]) => b.toString())
      .join('\n');
    expect(all).not.toContain(B.id);
    expect(all).not.toContain(otherSerialName);
    for (const secret of [
      'password_hash',
      'mfa_secret',
      'secret_hash',
      'secret_enc',
      'data_enc',
      'id_hash',
      'csrf_secret',
      'token_hash',
      'code_hash',
      '$argon2',
    ]) {
      expect(all, secret).not.toContain(secret);
    }
    expect(Object.keys(rows('users')[0]!).sort()).toEqual(
      ['created_at', 'email', 'id', 'last_login_at', 'name', 'status'].sort(),
    );
  });

  it('lets the client check the audit trail without EIRS', () => {
    let previous = Buffer.alloc(32);
    const log = rows('audit_logs');
    expect(log.length).toBeGreaterThan(3);
    for (const r of log) {
      const json = (v: string | null | undefined) => (v ? (JSON.parse(v) as unknown) : null);
      const fields = {
        companyKey: r.company_key,
        seq: r.seq,
        occurredAt: r.occurred_at,
        actorType: r.actor_type,
        actorId: r.actor_id,
        actorName: r.actor_name,
        roleCode: r.role_code,
        supportGrantId: r.support_grant_id,
        ip: r.ip,
        userAgent: r.user_agent,
        requestId: r.request_id,
        module: r.module,
        action: r.action,
        entityType: r.entity_type,
        entityId: r.entity_id,
        before: json(r.before_json),
        after: json(r.after_json),
      };
      expect(r.prev_hash).toBe(previous.toString('hex'));
      previous = createHash('sha256').update(previous).update(canonicalJson(fields)).digest();
      expect(r.row_hash, `row ${r.seq ?? ''}`).toBe(previous.toString('hex'));
    }
  });

  it('refuses a stored file that was changed', async () => {
    const path = join(cfg.documentsDir, 'exports', A.id, `${exportId}.bin`);
    const good = await readFile(path);
    const bad = Buffer.from(good);
    bad[100] = bad[100]! ^ 1;
    await writeFile(path, bad);
    expect((await download(admin, exportId)).status).toBe(500);
    await writeFile(path, good);
    expect((await download(admin, exportId)).status).toBe(200);
  });

  it('belongs to its company only', async () => {
    const bAdmin = await prisma.userMembership.findFirstOrThrow({
      where: { companyId: B.id },
      include: { user: true },
    });
    expect(bAdmin.user.id).not.toBe(adminUser.id);
    await prisma.userMembership.update({
      where: { userId_companyId: { userId: adminUser.id, companyId: A.id } },
      data: { status: 'active' },
    });
    const list = (await admin.req('GET', '/api/exports')).body as unknown as { id: string }[];
    expect(list.map((j) => j.id)).toEqual([exportId]);
    const elsewhere = await prisma.exportJob.findMany({ where: { companyId: B.id } });
    expect(elsewhere).toEqual([]);
  });

  it('still works when the company is read-only', async () => {
    await prisma.company.update({ where: { id: A.id }, data: { accessMode: 'read_only' } });
    await stepUp(admin, adminUser);
    const r = await admin.req('POST', '/api/exports', {});
    expect(r.status).toBe(202);
    expect((await waitFor(admin, String(r.body.id))).status).toBe('ready');
    await prisma.company.update({ where: { id: A.id }, data: { accessMode: 'active' } });
  });

  it('is deleted after 7 days, keeping the record', async () => {
    const service = app.get(ExportService);
    expect(await service.sweep(new Date(Date.now() + 8 * 86_400_000))).toBeGreaterThanOrEqual(2);
    expect(await readdir(join(cfg.documentsDir, 'exports', A.id))).toEqual([]);
    expect((await download(admin, exportId)).status).toBe(404);
    const job = await prisma.exportJob.findUniqueOrThrow({ where: { id: exportId } });
    expect(job.status).toBe('expired');
  });
});
