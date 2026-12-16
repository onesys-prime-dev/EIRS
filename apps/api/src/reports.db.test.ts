/**
 * Step 5 end to end against DB_TEST_NAME: the reports, their files and the dashboard (Gate 5:
 * the formula-injection test). All data is made up.
 */
import { inflateRawSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sha256 } from '@eirs/crypto';
import { manilaDate } from '@eirs/shared';
import {
  type Client,
  makeCompany,
  makeUser,
  prisma,
  signIn,
  startApp,
  stopApp,
  type TestCompany,
} from './testing/harness.js';

let A: TestCompany;
let B: TestCompany;
let admin: Client;
let other: Client;
let accountant: Client;
let auditor: Client;
let cashier: Client;
let scInvoice: string;
let cancelledInvoice: string;

const today = manilaDate();
const period = `from=${today}&to=${today}`;
const FORMULA = '=HYPERLINK("http://example.test","click")';

const code = (r: { body: Record<string, unknown> }) =>
  (r.body.error as { code?: string } | undefined)?.code;

interface Report {
  rows: Record<string, string>[];
  totals: Record<string, string> | null;
  rowCount: number;
}

async function ok(c: Client, method: string, path: string, body?: unknown) {
  const r = await c.req(method, path, body);
  expect(r.body.error).toBeUndefined();
  return r.body;
}

const report = async (c: Client, id: string, query = period) =>
  (await ok(c, 'GET', `/api/reports/${id}?${query}`)) as unknown as Report;

/** The sheet inside a downloaded workbook. */
function sheetOf(zip: Buffer): string {
  let at = zip.readUInt32LE(zip.length - 6);
  for (let i = 0; i < zip.readUInt16LE(zip.length - 12); i++) {
    const nameLength = zip.readUInt16LE(at + 28);
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
    if (name === 'xl/worksheets/sheet1.xml') {
      const local = zip.readUInt32LE(at + 42);
      const start = local + 30 + zip.readUInt16LE(local + 26);
      return inflateRawSync(zip.subarray(start, start + zip.readUInt32LE(at + 20))).toString();
    }
    at += 46 + nameLength;
  }
  throw new Error('no sheet');
}

async function setUp(label: string): Promise<TestCompany> {
  const company = await makeCompany(label);
  await prisma.company.update({
    where: { id: company.id },
    data: { eisCertNumber: '00000003', acknowledgementCertNo: 'AC-TEST-3' },
  });
  return company;
}

beforeAll(async () => {
  await startApp();
  A = await setUp('report-A');
  B = await setUp('report-B');
  const users = {
    admin: await makeUser('report-admin', [{ companyId: A.id, role: 'client_admin' }]),
    other: await makeUser('report-other', [{ companyId: B.id, role: 'client_admin' }]),
    accountant: await makeUser('report-acct', [{ companyId: A.id, role: 'accountant' }]),
    auditor: await makeUser('report-auditor', [{ companyId: A.id, role: 'auditor' }]),
    cashier: await makeUser('report-cashier', [{ companyId: A.id, role: 'encoder' }]),
  };
  admin = await signIn(users.admin, A.id);
  other = await signIn(users.other, B.id);
  accountant = await signIn(users.accountant, A.id);
  auditor = await signIn(users.auditor, A.id);
  cashier = await signIn(users.cashier, A.id);

  const productId = (
    await ok(admin, 'POST', '/api/products', {
      code: 'R-1',
      description: 'Report item',
      unit: 'pc',
      unitPrice: '112.00',
      priceIncludesVat: true,
      taxType: 'VATABLE',
      discountFlags: ['sc_pwd_general'],
    })
  ).id as string;
  const rules = (await ok(admin, 'GET', '/api/tax/discount-rules')) as unknown as {
    id: string;
    category: string;
    system: boolean;
  }[];
  const sc = rules.find((r) => r.system && r.category === 'SC')!;
  await ok(admin, 'POST', `/api/tax/discount-rules/${sc.id}/approve`, {});
  await ok(admin, 'POST', '/api/series', {
    branchId: A.branchId,
    docType: 'CREDIT_MEMO',
    prefix: 'CM-',
    padding: 6,
    startNumber: 1,
  });

  const issue = async (body: object) => {
    const d = await ok(admin, 'POST', '/api/drafts', {
      branchId: A.branchId,
      lines: [{ productId, qty: '2' }],
      ...body,
    });
    return (await ok(admin, 'POST', `/api/drafts/${d.id as string}/issue`, {})).invoiceId as string;
  };
  scInvoice = await issue({
    buyerName: FORMULA,
    claims: [
      {
        category: 'SC',
        idType: 'OSCA ID',
        idNumber: 'OSCA-112233',
        holderName: 'Made Up Senior',
        lineNos: [1],
      },
    ],
  });
  cancelledInvoice = await issue({ buyerName: 'Cancelled Buyer' });
  await ok(admin, 'POST', `/api/invoices/${cancelledInvoice}/cancel`, { reason: 'Made-up error' });
  await ok(admin, 'POST', `/api/invoices/${scInvoice}/memos`, {
    reasonCode: 'RETURN',
    reason: 'Made-up return',
    lines: [{ lineNo: 1, qty: '1' }],
  });
});

afterAll(stopApp);

describe('reports', () => {
  it('sales book lists every number in order; cancelled ones carry no amounts', async () => {
    const r = await report(admin, 'sales-book');
    expect(r.rows.map((x) => [x.serialNo, x.status, x.total])).toEqual([
      ['INV-00000001', 'Issued', '160.00'],
      ['INV-00000002', 'Cancelled', ''],
    ]);
    expect(r.totals).toMatchObject({ date: 'Total', total: '160.00', vatExemptSales: '160.00' });
  });

  it('senior citizen sales show the holder and ID, and name the credit memos', async () => {
    const r = await report(accountant, 'sc-sales');
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({
      holder: 'Made Up Senior',
      idNumber: 'OSCA-112233',
      gross: '224.00',
      vatRemoved: '24.00',
      discount: '40.00',
      net: '160.00',
      memos: 'CM-000001',
    });
    for (const id of ['pwd-sales', 'nac-sales', 'sp-sales']) {
      expect(await report(admin, id)).toMatchObject({ rows: [], totals: null });
    }
  });

  it('sales summary agrees with the Sales screen', async () => {
    const r = await report(admin, 'sales-summary');
    const screen = await ok(admin, 'GET', `/api/sales/summary?${period}`);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({
      period: today,
      branch: 'Head office',
      invoiceCount: '1',
      memoCount: '1',
      cancelledCount: '1',
      net: '80.00',
    });
    expect(screen.totals).toMatchObject({ net: '80.00' });
  });

  it('list cancellations, memos, transmissions, the audit trail and who has access', async () => {
    const cancelled = await report(admin, 'cancelled');
    expect(cancelled.rows).toEqual([
      expect.objectContaining({
        serialNo: 'INV-00000002',
        reason: 'Made-up error',
        by: 'Test report-admin',
        total: '224.00',
      }),
    ]);
    expect((await report(admin, 'memos')).rows).toEqual([
      expect.objectContaining({
        serialNo: 'CM-000001',
        invoice: 'INV-00000001',
        total: '80.00',
      }),
    ]);
    const sent = await report(admin, 'transmissions');
    expect(sent.rows.map((x) => [x.serialNo, x.status])).toEqual([
      ['INV-00000001', 'Waiting'],
      ['INV-00000002', 'Cancelled: not to be sent'],
      ['CM-000001', 'Waiting'],
    ]);
    const audit = await report(auditor, 'audit-trail');
    expect(audit.rows.map((x) => x.action)).toEqual(
      expect.arrayContaining(['invoice.issue', 'invoice.cancel', 'memo.issue']),
    );
    const users = await report(auditor, 'user-access');
    expect(users.rows).toHaveLength(4);
    expect(users.rows.map((x) => x.email).join()).not.toContain('report-other');
  });

  it('are limited to the roles of the permission matrix', async () => {
    expect((await cashier.req('GET', '/api/reports')).status).toBe(403);
    for (const path of [`sales-book?${period}`, `sc-sales?${period}`]) {
      expect((await cashier.req('GET', `/api/reports/${path}`)).status).toBe(403);
    }
    const file = await cashier.download(`/api/reports/sc-sales/file?${period}&format=xlsx`);
    expect(file.status).toBe(403);
    // An accountant sees reports but not who has access.
    expect((await accountant.req('GET', '/api/reports/user-access')).status).toBe(403);
    const list = (await ok(accountant, 'GET', '/api/reports')) as unknown as { id: string }[];
    expect(list.map((r) => r.id)).not.toContain('user-access');
    expect(list.map((r) => r.id)).toContain('audit-trail');
    expect((await admin.req('GET', '/api/reports/nothing')).status).toBe(404);
    expect((await admin.req('GET', '/api/reports/constructor')).status).toBe(404);
  });

  it('never show another company anything', async () => {
    for (const id of ['sales-book', 'sc-sales', 'memos', 'cancelled', 'transmissions']) {
      expect((await report(other, id)).rows).toEqual([]);
    }
    const theirs = await other.req(
      'GET',
      `/api/reports/sales-book?${period}&branchId=${A.branchId}`,
    );
    expect(theirs.status).toBe(404);
  });

  it('refuse a missing or too long period', async () => {
    expect(code(await admin.req('GET', '/api/reports/sales-book'))).toBe('VALIDATION_FAILED');
    expect(
      code(await admin.req('GET', `/api/reports/sales-book?from=2025-01-01&to=${today}`)),
    ).toBe('VALIDATION_FAILED');
  });
});

describe('report files', () => {
  it('neutralise text that a spreadsheet could run (SEC-IN-3)', async () => {
    const file = await admin.download(`/api/reports/sales-book/file?${period}&format=xlsx`);
    expect(file.status).toBe(200);
    expect(file.type).toContain('spreadsheetml');
    const sheet = sheetOf(file.bytes);
    expect(sheet).toContain("'=HYPERLINK(&quot;http://example.test&quot;");
    expect(sheet).not.toContain('<f>');
    expect(sheet).toContain('<v>160.00</v>');
  });

  it('come as PDF, and every export is audited with its fingerprint', async () => {
    const file = await accountant.download(`/api/reports/sc-sales/file?${period}&format=pdf`);
    expect(file.status).toBe(200);
    expect(file.bytes.subarray(0, 5).toString()).toBe('%PDF-');
    const last = await prisma.auditLog.findFirstOrThrow({
      where: { companyId: A.id, action: 'report.export' },
      orderBy: { seq: 'desc' },
    });
    expect(last.afterJson).toMatchObject({
      report: 'sc-sales',
      format: 'pdf',
      rows: 1,
      sha256: sha256(file.bytes).toString('hex'),
    });
    // The log names the report, never the people in it.
    expect(JSON.stringify(last.afterJson)).not.toContain('OSCA-112233');
    const viewed = await prisma.auditLog.count({
      where: { companyId: A.id, action: 'report.view' },
    });
    expect(viewed).toBeGreaterThan(0);
  });
});

describe('dashboard', () => {
  interface Dashboard {
    sales: {
      today: { net: string; invoices: number };
      branches: { name: string; month: string }[];
      days: { date: string; net: string }[];
    } | null;
    documents: { waiting: number; failed: number } | null;
    drafts: number | null;
    recent: { serialNo: string }[];
  }
  const get = async (c: Client) => (await ok(c, 'GET', '/api/dashboard')) as unknown as Dashboard;

  it('shows sales and what is waiting for BIR', async () => {
    const d = await get(admin);
    expect(d.sales?.today).toMatchObject({ net: '80.00', invoices: 1 });
    expect(d.sales?.branches).toEqual([expect.objectContaining({ month: '80.00' })]);
    expect(d.sales?.days).toHaveLength(14);
    expect(d.sales?.days.at(-1)).toEqual({ date: today, net: '80.00' });
    // The invoice and its memo; the cancelled invoice is never sent.
    expect(d.documents).toEqual({ waiting: 2, failed: 0 });
    expect(d.recent.map((r) => r.serialNo)).toEqual(['INV-00000002', 'INV-00000001']);
  });

  it('gives a cashier only their part, and another company nothing', async () => {
    const mine = await get(cashier);
    expect(mine.sales).toBeNull();
    expect(mine.documents).toBeNull();
    expect(mine.drafts).toBe(0);
    expect(mine.recent).toHaveLength(2);

    const theirs = await get(other);
    expect(theirs.sales?.today).toMatchObject({ net: '0.00', invoices: 0 });
    expect(theirs.documents).toEqual({ waiting: 0, failed: 0 });
    expect(theirs.recent).toEqual([]);
  });
});
