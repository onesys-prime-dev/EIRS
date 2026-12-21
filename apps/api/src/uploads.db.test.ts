/**
 * File upload against DB_TEST_NAME (S7.6): valid rows are issued, the rest are listed with the
 * reason, and sending the same file again issues nothing twice. All data is made up.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readSheet } from '@eirs/documents';
import { manilaDate } from '@eirs/shared';
import {
  base,
  type Client,
  makeCompany,
  makeUser,
  prisma,
  signIn,
  startApp,
  stopApp,
  type TestCompany,
} from './testing/harness.js';
import { saleTime } from './modules/uploads/sales-file.js';
import { SESSION_COOKIE } from './common/cookies.js';

let A: TestCompany;
let admin: Client;
let encoder: Client;
let auditor: Client;
let branch2: string;

type Body = Record<string, unknown>;
interface Row {
  rowNo: number;
  posReference: string;
  status: string;
  serialNo: string | null;
  errorCode: string | null;
  errorMessage: string | null;
}

async function ok(c: Client, method: string, path: string, body?: unknown): Promise<Body> {
  const r = await c.req(method, path, body);
  expect(r.body.error).toBeUndefined();
  return r.body;
}

async function upload(c: Client, content: string | Buffer, branchId = A.branchId, csrf = true) {
  const res = await fetch(`${base}/api/uploads?branchId=${branchId}&filename=sales.csv`, {
    method: 'POST',
    headers: {
      'content-type': 'application/octet-stream',
      cookie: `${SESSION_COOKIE}=${c.cookie}`,
      ...(csrf && { 'x-csrf-token': c.csrf! }),
    },
    body: new Uint8Array(Buffer.from(content)),
  });
  return { status: res.status, body: (await res.json()) as Body };
}

/** Waits for the background work to finish. */
async function finished(c: Client, id: string) {
  for (let i = 0; i < 200; i++) {
    const job = (await ok(c, 'GET', `/api/uploads/${id}`)) as Body & { rows: Row[] };
    if (job.status === 'done' || job.status === 'failed') return job;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('The upload did not finish');
}

const invoices = () => prisma.invoice.count({ where: { companyId: A.id } });

const FILE = [
  'pos_reference,product_code,qty,unit_price,buyer_name,buyer_tin,expected_total',
  'U-1,UP-1,2,,Made-up Buyer,123-456-789-000,336.00',
  'U-1,UP-1,1,,,,',
  'U-2,UP-1,1,100.00,,,',
  'U-3,NOPE,1,,,,',
  'U-4,UP-1,1,,,,999.00',
  ',UP-1,1,,,,',
  'U-5,UP-1,abc,,,,',
].join('\r\n');

beforeAll(async () => {
  await startApp();
  A = await makeCompany('upload-A');
  await prisma.company.update({
    where: { id: A.id },
    data: { eisCertNumber: '00000008', acknowledgementCertNo: 'AC-TEST-8' },
  });
  admin = await signIn(
    await makeUser('upload-admin', [{ companyId: A.id, role: 'client_admin' }]),
    A.id,
  );
  auditor = await signIn(
    await makeUser('upload-auditor', [{ companyId: A.id, role: 'auditor' }]),
    A.id,
  );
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
  const clerk = await makeUser('upload-clerk', [{ companyId: A.id, role: 'encoder' }]);
  await prisma.userMembership.updateMany({
    where: { userId: clerk.id },
    data: { branchId: A.branchId },
  });
  encoder = await signIn(clerk, A.id);
  await ok(admin, 'POST', '/api/products', {
    code: 'UP-1',
    description: 'Upload item',
    unit: 'pc',
    unitPrice: '112.00',
    priceIncludesVat: true,
    taxType: 'VATABLE',
    discountFlags: [],
  });
});

afterAll(async () => {
  await stopApp();
});

describe('sale dates in files', () => {
  it('are read as Philippine time, or not at all', () => {
    const t = (text: string, numeric = false) => saleTime({ text, numeric }, false);
    expect(t('2026-12-16')).toBe('2026-12-16T00:00:00+08:00');
    expect(t('2026-12-16 14:30')).toBe('2026-12-16T14:30:00+08:00');
    expect(t('46372.5', true)).toBe('2026-12-16T12:00:00+08:00');
    expect(t('2026-12-16T06:30:00Z')).toBe('2026-12-16T06:30:00Z');
    for (const bad of ['12/16/2026', '2026-02-30', 'yesterday', '']) expect(t(bad)).toBeNull();
  });
});

describe('uploading a sales file', () => {
  let jobId: string;

  it('issues the good sales and says why each other row was refused', async () => {
    const before = await invoices();
    const r = await upload(admin, FILE);
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ rows: 7, rejected: 2 });
    jobId = r.body.id as string;
    const job = await finished(admin, jobId);
    expect(job).toMatchObject({ status: 'done', rowsTotal: 7, rowsIssued: 3, rowsRejected: 4 });
    expect(await invoices()).toBe(before + 2);
    expect(job.rows.map((x) => [x.rowNo, x.posReference, x.status, x.errorCode])).toEqual([
      [2, 'U-1', 'issued', null],
      [3, 'U-1', 'issued', null],
      [4, 'U-2', 'issued', null],
      [5, 'U-3', 'rejected', 'UNKNOWN_PRODUCT'],
      [6, 'U-4', 'rejected', 'TOTALS_MISMATCH'],
      [7, '', 'rejected', 'VALIDATION_FAILED'],
      [8, 'U-5', 'rejected', 'VALIDATION_FAILED'],
    ]);
    expect(job.rows[0]!.serialNo).toBe(job.rows[1]!.serialNo);

    const invoice = await prisma.invoice.findFirstOrThrow({
      where: { companyId: A.id, posReference: 'U-1' },
    });
    expect(invoice).toMatchObject({ source: 'upload', buyerName: 'Made-up Buyer' });
    expect(invoice.totalAmountDue.toFixed(2)).toBe('336.00');
    const logged = await prisma.auditLog.findFirstOrThrow({
      where: { entityId: invoice.id, action: 'invoice.issue' },
    });
    expect(logged.actorName).toContain('upload-admin');
    // Buyer details do not stay behind in the upload's rows.
    const kept = await prisma.importRow.findMany({ where: { importJobId: jobId } });
    expect(kept.every((row) => row.dataEnc === null)).toBe(true);
  });

  it('issues nothing twice when the same file is sent again', async () => {
    const before = await invoices();
    const again = await upload(admin, FILE);
    const job = await finished(admin, again.body.id as string);
    expect(job.rows.slice(0, 3).map((x) => x.status)).toEqual([
      'duplicate',
      'duplicate',
      'duplicate',
    ]);
    // Said as such, not left as "0 issued, 0 refused".
    expect(job).toMatchObject({ rowsIssued: 0, rowsDuplicate: 3 });
    expect(await invoices()).toBe(before);
    expect(await prisma.invoiceDraft.count({ where: { companyId: A.id, status: 'draft' } })).toBe(
      0,
    );
  });

  it('gives the result as a spreadsheet', async () => {
    const file = await admin.download(`/api/uploads/${jobId}/result`);
    expect(file.status).toBe(200);
    const sheet = readSheet(file.bytes, { maxRows: 50, maxColumns: 10, maxCellLength: 600 });
    const text = sheet.rows.flatMap((r) => r.cells.map((c) => c.text)).join('|');
    expect(text).toContain('UNKNOWN_PRODUCT');
    expect(text).toContain('U-2');
  });

  it('keeps each user to their own branch and permissions', async () => {
    const today = manilaDate();
    const mine = `pos_reference,sale_date,product_code,qty\nU-20,${today},UP-1,1\n`;
    expect((await upload(encoder, mine, branch2)).status).toBe(403);
    const r = await upload(encoder, mine);
    expect(r.status).toBe(201);
    expect((await finished(encoder, r.body.id as string)).rowsIssued).toBe(1);
    // The other branch's uploads are not theirs to see.
    const other = await upload(admin, 'pos_reference,product_code,qty\nU-21,UP-1,1\n', branch2);
    await finished(admin, other.body.id as string);
    expect((await encoder.req('GET', `/api/uploads/${other.body.id as string}`)).status).toBe(404);
    expect((await upload(auditor, mine)).status).toBe(403);
    expect((await upload(admin, mine, A.branchId, false)).status).toBe(403);
  });

  it('refuses a file it cannot trust', async () => {
    for (const [content, message] of [
      ['name,qty\nx,1\n', /Unknown column/],
      ['pos_reference,qty\nx,1\n', /Missing column: product_code/],
      ['', /./],
      [Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 1, 2]), /\.xls/],
    ] as const) {
      const r = await upload(admin, content);
      expect(r.status).toBe(422);
      expect((r.body.error as { message: string }).message).toMatch(message);
    }
    expect((await upload(admin, Buffer.alloc(11 * 1024 * 1024, 'a'))).status).toBe(413);
  });
});
