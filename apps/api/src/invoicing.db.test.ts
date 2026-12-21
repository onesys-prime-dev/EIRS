/**
 * Invoicing end to end against DB_TEST_NAME (Step 3 exit checks, Gate 3): numbers without gaps or
 * duplicates under 1,000 parallel issues, issued records that cannot be changed, the content
 * fingerprint, encrypted claim details, PDFs, cancellation and company separation.
 * All data is made up.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sha256 } from '@eirs/crypto';
import {
  createPrismaClient,
  invoiceUnchanged,
  tenantClient,
  verifyChain,
  type PrismaClient,
} from '@eirs/db';
import { manilaDate, uuidv7 } from '@eirs/shared';
import { AuditService } from './common/audit.service.js';
import { requestContext, type RequestContext } from './common/context.js';
import { InvoiceService } from './modules/invoices/invoice.service.js';
import {
  cfg,
  type Client,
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

let owner: PrismaClient;
let A: TestCompany;
let B: TestCompany;
let admin: Client;
let other: Client;
let adminUser: TestUser;
let vatable: string;
let exempt: string;

const CERT = '00000001';

async function certify(companyId: string) {
  await prisma.company.update({
    where: { id: companyId },
    data: { eisCertNumber: CERT, acknowledgementCertNo: 'AC-TEST-1' },
  });
}

async function newProduct(c: Client, code: string, extra: object = {}): Promise<string> {
  const r = await c.req('POST', '/api/products', {
    code,
    description: `Item ${code}`,
    unit: 'pc',
    unitPrice: '112',
    priceIncludesVat: true,
    taxType: 'VATABLE',
    discountFlags: ['sc_pwd_general'],
    ...extra,
  });
  expect(r.status).toBe(201);
  return r.body.id as string;
}

const scClaim = {
  category: 'SC',
  idType: 'OSCA ID',
  idNumber: 'OSCA-998877',
  holderName: 'Made Up Senior',
  lineNos: [1],
};

async function draft(c: Client, companyBranch: string, body: object = {}): Promise<string> {
  const r = await c.req('POST', '/api/drafts', {
    branchId: companyBranch,
    lines: [{ productId: vatable, qty: '2' }],
    ...body,
  });
  expect(r.body.error).toBeUndefined();
  expect(r.status).toBe(201);
  return r.body.id as string;
}

async function issue(c: Client, draftId: string, body: object = {}): Promise<string> {
  const r = await c.req('POST', `/api/drafts/${draftId}/issue`, body);
  expect(r.body.error).toBeUndefined();
  return r.body.invoiceId as string;
}

const errorCode = (r: { body: Record<string, unknown> }) =>
  (r.body.error as { code?: string } | undefined)?.code;

beforeAll(async () => {
  await startApp();
  owner = createPrismaClient({ role: 'migrator', database: process.env.DB_TEST_NAME });
  A = await makeCompany('inv-A');
  B = await makeCompany('inv-B');
  await certify(A.id);
  await certify(B.id);
  adminUser = await makeUser('inv-admin-a', [{ companyId: A.id, role: 'client_admin' }]);
  const adminB = await makeUser('inv-admin-b', [{ companyId: B.id, role: 'client_admin' }]);
  admin = await signIn(adminUser, A.id);
  other = await signIn(adminB, B.id);
  vatable = await newProduct(admin, 'V-1');
  exempt = await newProduct(admin, 'E-1', { taxType: 'EXEMPT', unitPrice: '50' });

  const rules = (await admin.req('GET', '/api/tax/discount-rules')).body as unknown as {
    id: string;
    category: string;
    system: boolean;
  }[];
  const sc = rules.find((r) => r.system && r.category === 'SC')!;
  expect((await admin.req('POST', `/api/tax/discount-rules/${sc.id}/approve`, {})).status).toBe(
    200,
  );
});

afterAll(async () => {
  await owner?.$disconnect();
  await stopApp();
});

describe('issuing', () => {
  it('takes the next number, computes the totals itself and creates the BIR e-documents', async () => {
    const d = await draft(admin, A.branchId);
    const id = await issue(admin, d, { expectedTotalDue: '224.00' });

    const inv = (await admin.req('GET', `/api/invoices/${id}`)).body;
    expect(inv).toMatchObject({
      serialNo: 'INV-00000001',
      status: 'issued',
      unchanged: true,
      totals: { totalDue: '224.00', vatableSales: '200.00', vatAmount: '24.00' },
    });
    const eis = inv.eisDocuments as { transClass: string; eisUniqueId: string; total: string }[];
    expect(eis.map((e) => [e.transClass, e.total])).toEqual([['01', '224.00']]);
    const eisId = eis[0]!.eisUniqueId;
    expect(eisId).toMatch(/^[A-Z0-9]{24}$/);
    expect(eisId.slice(0, 16)).toBe(`${manilaDate().replaceAll('-', '')}${CERT}`);

    // The draft is spent: it cannot be issued or changed again.
    const again = await admin.req('POST', `/api/drafts/${d}/issue`, {});
    expect([again.status, errorCode(again)]).toEqual([409, 'CONFLICT']);
    const edit = await admin.req('PATCH', `/api/drafts/${d}`, {
      branchId: A.branchId,
      lines: [{ productId: vatable, qty: '9' }],
    });
    expect(edit.status).toBe(409);
  });

  it('refuses a total the user did not see, without using a number', async () => {
    const d = await draft(admin, A.branchId);
    const bad = await admin.req('POST', `/api/drafts/${d}/issue`, { expectedTotalDue: '1.00' });
    expect([bad.status, errorCode(bad)]).toEqual([422, 'TOTALS_MISMATCH']);
    const id = await issue(admin, d);
    expect((await admin.req('GET', `/api/invoices/${id}`)).body.serialNo).toBe('INV-00000002');
  });

  it('makes one e-document per transaction class', async () => {
    const d = await draft(admin, A.branchId, {
      lines: [
        { productId: vatable, qty: '1' },
        { productId: exempt, qty: '1' },
        {
          description: 'Export service',
          unit: 'job',
          qty: '1',
          unitPrice: '10',
          priceIncludesVat: false,
          taxType: 'ZERO_RATED',
        },
      ],
    });
    const inv = (await admin.req('GET', `/api/invoices/${await issue(admin, d)}`)).body;
    const eis = inv.eisDocuments as { transClass: string; total: string }[];
    expect(eis.map((e) => [e.transClass, e.total])).toEqual([
      ['01', '112.00'],
      ['02', '10.00'],
      ['03', '50.00'],
    ]);
  });

  it('keeps discount holder details encrypted and out of the audit trail', async () => {
    const d = await draft(admin, A.branchId, { claims: [scClaim] });
    const shown = await admin.req('GET', `/api/drafts/${d}`);
    expect(JSON.stringify(shown.body)).toContain(scClaim.idNumber);

    const id = await issue(admin, d, { expectedTotalDue: '160.00' });
    const row = await prisma.invoiceDiscountClaim.findFirstOrThrow({ where: { invoiceId: id } });
    expect(Buffer.from(row.idNumberEnc).toString('latin1')).not.toContain(scClaim.idNumber);
    expect(Buffer.from(row.holderNameEnc).toString('latin1')).not.toContain(scClaim.holderName);
    expect([row.discountAmount.toFixed(2), row.vatRemoved.toFixed(2)]).toEqual(['40.00', '24.00']);
    expect([row.exemptSales.toFixed(2), row.netAmount.toFixed(2)]).toEqual(['160.00', '160.00']);

    const view = JSON.stringify((await admin.req('GET', `/api/invoices/${id}`)).body);
    expect(view).not.toContain(scClaim.idNumber);
    expect(view).toContain('••••8877');
    const audit = await prisma.auditLog.findMany({ where: { companyId: A.id } });
    const logged = JSON.stringify(audit.map((e) => [e.beforeJson, e.afterJson]));
    expect(logged).not.toContain(scClaim.idNumber);
    expect(logged).not.toContain(scClaim.holderName);
  });

  it('refuses a discount that cannot apply, and typed-in items never qualify', async () => {
    const d = await draft(admin, A.branchId, {
      lines: [
        {
          description: 'Typed item',
          unit: 'pc',
          qty: '1',
          unitPrice: '112',
          priceIncludesVat: true,
          taxType: 'VATABLE',
        },
      ],
      claims: [scClaim],
    });
    const r = await admin.req('POST', `/api/drafts/${d}/issue`, {});
    expect([r.status, errorCode(r)]).toEqual([422, 'VALIDATION_FAILED']);
    expect(JSON.stringify(r.body)).toContain('does not qualify');
  });

  it('needs an EIS certificate number and an active series', async () => {
    const C = await makeCompany('inv-C');
    const u = await makeUser('inv-admin-c', [{ companyId: C.id, role: 'client_admin' }]);
    const c = await signIn(u, C.id);
    const p = await newProduct(c, 'C-1');
    const d = await draft(c, C.branchId, { lines: [{ productId: p, qty: '1' }] });
    const none = await c.req('POST', `/api/drafts/${d}/issue`, {});
    expect(errorCode(none)).toBe('BIR_NOT_CONFIGURED');
    await certify(C.id);
    await prisma.documentSeries.update({ where: { id: C.seriesId }, data: { status: 'closed' } });
    expect(errorCode(await c.req('POST', `/api/drafts/${d}/issue`, {}))).toBe('SERIES_NOT_SET');
  });
});

describe('locked records (SEC-IN-4, DB-2)', () => {
  let id: string;
  beforeAll(async () => {
    id = await issue(admin, await draft(admin, A.branchId, { claims: [scClaim] }));
  });

  type Attempt = [string, (db: PrismaClient, id: string) => PromiseLike<number>];
  const attempts: Attempt[] = [
    [
      'change a total',
      (db, i) => db.$executeRaw`UPDATE invoices SET total_amount_due = 1 WHERE id = ${i}`,
    ],
    [
      'change the number',
      (db, i) => db.$executeRaw`UPDATE invoices SET serial_no = 'X' WHERE id = ${i}`,
    ],
    ['delete the invoice', (db, i) => db.$executeRaw`DELETE FROM invoices WHERE id = ${i}`],
    [
      'change a line',
      (db, i) => db.$executeRaw`UPDATE invoice_items SET qty = 9 WHERE invoice_id = ${i}`,
    ],
    [
      'delete a claim',
      (db, i) => db.$executeRaw`DELETE FROM invoice_discount_claims WHERE invoice_id = ${i}`,
    ],
    [
      'change an e-document',
      (db, i) => db.$executeRaw`UPDATE eis_documents SET total_amount = 1 WHERE document_id = ${i}`,
    ],
  ];

  it.each(attempts)('the app user cannot %s', async (_name, attempt) => {
    await expect(attempt(prisma, id)).rejects.toThrow(/denied/i);
  });

  it.each(attempts)('not even the schema owner can %s', async (_name, attempt) => {
    await expect(attempt(owner, id)).rejects.toThrow(/cannot|locked/i);
  });

  it('a status can only go from issued to cancelled', async () => {
    const d = await issue(admin, await draft(admin, A.branchId));
    await admin.req('POST', `/api/invoices/${d}/cancel`, { reason: 'Wrong buyer' });
    await expect(
      prisma.$executeRaw`UPDATE invoices SET status = 'issued' WHERE id = ${d}`,
    ).rejects.toThrow(/only status change/);
  });

  it('the fingerprint matches the stored record and detects any change to it', async () => {
    const inv = await prisma.invoice.findUniqueOrThrow({
      where: { id },
      include: { items: true, claims: true },
    });
    const { items, claims, ...header } = inv;
    expect(invoiceUnchanged(header, items, claims)).toBe(true);
    const tampered = [
      invoiceUnchanged({ ...header, totalAmountDue: '1.00' }, items, claims),
      invoiceUnchanged({ ...header, buyerName: 'Someone else' }, items, claims),
      invoiceUnchanged(header, [{ ...items[0]!, qty: '3' }], claims),
      invoiceUnchanged(header, items, []),
    ];
    expect(tampered).toEqual([false, false, false, false]);
  });
});

describe('cancellation', () => {
  it('needs a reason, keeps the number and happens once', async () => {
    const id = await issue(admin, await draft(admin, A.branchId));
    const before = (await admin.req('GET', `/api/invoices/${id}`)).body.serialNo;
    expect((await admin.req('POST', `/api/invoices/${id}/cancel`, {})).status).toBe(422);
    const ok = await admin.req('POST', `/api/invoices/${id}/cancel`, { reason: 'Entered twice' });
    expect(ok.status).toBe(200);
    const after = (await admin.req('GET', `/api/invoices/${id}`)).body;
    expect(after).toMatchObject({ serialNo: before, status: 'cancelled', unchanged: true });
    expect(after.cancellation).toMatchObject({ reason: 'Entered twice' });
    const twice = await admin.req('POST', `/api/invoices/${id}/cancel`, { reason: 'Again' });
    expect(errorCode(twice)).toBe('DOCUMENT_ALREADY_CANCELLED');
  });

  it('is refused once BIR has a document', async () => {
    const id = await issue(admin, await draft(admin, A.branchId));
    await prisma.eisDocument.updateMany({
      where: { documentId: id },
      data: { status: 'received' },
    });
    const r = await admin.req('POST', `/api/invoices/${id}/cancel`, { reason: 'Too late' });
    expect(errorCode(r)).toBe('CANCEL_NOT_ALLOWED');
  });
});

describe('PDF and email', () => {
  it('refuses the PDF of a record that was changed, and raises a SEV-1 alert', async () => {
    const real = await issue(admin, await draft(admin, A.branchId));
    // Issued rows cannot be altered, so a copy with a fingerprint that does not fit stands in.
    const row = await prisma.invoice.findUniqueOrThrow({ where: { id: real } });
    const forged = uuidv7();
    await prisma.invoice.create({
      data: {
        ...row,
        id: forged,
        serialNumber: 900_001n,
        serialNo: 'INV-FORGED',
        contentHash: Buffer.alloc(32, 9),
      },
    });
    for (let i = 0; i < 2; i++) {
      const r = await admin.req('GET', `/api/invoices/${forged}/pdf`);
      expect([r.status, errorCode(r)]).toEqual([409, 'DOCUMENT_CHANGED']);
    }
    const alerts = await prisma.alert.findMany({
      where: { companyId: A.id, dedupeKey: `content_changed:invoice:${forged}` },
    });
    expect(alerts.map((a) => a.severity)).toEqual(['SEV1']);
    expect(
      await prisma.auditLog.count({ where: { entityId: forged, action: 'invoice.pdf' } }),
    ).toBe(0);
  });

  it('stores the original outside the web root; later copies are marked and audited', async () => {
    const id = await issue(admin, await draft(admin, A.branchId));
    const first = await admin.download(`/api/invoices/${id}/pdf`);
    expect([first.status, first.type]).toEqual([200, 'application/pdf']);
    const file = await prisma.documentFile.findFirstOrThrow({ where: { documentId: id } });
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the test's own temp folder
    const stored = await readFile(join(cfg.documentsDir, file.path));
    expect(stored.equals(first.bytes)).toBe(true);
    expect(sha256(stored).equals(Buffer.from(file.sha256))).toBe(true);

    const second = await admin.download(`/api/invoices/${id}/pdf`);
    expect(second.bytes.equals(first.bytes)).toBe(false);
    const audit = await prisma.auditLog.findMany({
      where: { entityId: id, action: 'invoice.pdf' },
      orderBy: { seq: 'asc' },
    });
    expect(audit.map((a) => (a.afterJson as { copy: string }).copy)).toEqual([
      'original',
      'reprint',
    ]);

    const sent = await admin.req('POST', `/api/invoices/${id}/email`, { to: 'buyer@example.test' });
    expect(sent.status).toBe(200);
    expect(mailer.sent.at(-1)?.attachments?.[0]?.content.equals(first.bytes)).toBe(true);
  });
});

describe('company and branch separation', () => {
  it("another company cannot see, print, cancel or use this company's records", async () => {
    const d = await draft(admin, A.branchId);
    const id = await issue(admin, await draft(admin, A.branchId));
    expect((await other.req('GET', `/api/drafts/${d}`)).status).toBe(404);
    expect((await other.req('POST', `/api/drafts/${d}/issue`, {})).status).toBe(404);
    expect((await other.req('GET', `/api/invoices/${id}`)).status).toBe(404);
    expect((await other.download(`/api/invoices/${id}/pdf`)).status).toBe(404);
    const cancel = await other.req('POST', `/api/invoices/${id}/cancel`, { reason: 'x' });
    expect(cancel.status).toBe(404);
    const list = await other.req('GET', '/api/invoices');
    expect(list.body.items).toEqual([]);
    for (const body of [
      { branchId: A.branchId, lines: [{ productId: vatable, qty: '1' }] },
      { branchId: B.branchId, lines: [{ productId: vatable, qty: '1' }] },
    ]) {
      expect((await other.req('POST', '/api/drafts', body)).status).toBe(404);
    }
  });

  it('a cashier tied to a branch works only in that branch', async () => {
    const made = await admin.req('POST', '/api/branches', {
      branchCode: '00001',
      name: 'Second',
      addressLine: '2 Test St.',
      city: 'Test City',
      province: 'Test Province',
      zip: '1000',
    });
    const second = made.body.id as string;
    const cashier = await makeUser('inv-cashier', [{ companyId: A.id, role: 'encoder' }]);
    await prisma.userMembership.updateMany({
      where: { userId: cashier.id },
      data: { branchId: second },
    });
    const c = await signIn(cashier, A.id);
    const headOffice = await issue(admin, await draft(admin, A.branchId));
    const r = await c.req('POST', '/api/drafts', {
      branchId: A.branchId,
      lines: [{ productId: vatable, qty: '1' }],
    });
    expect(r.status).toBe(403);
    expect((await c.req('GET', `/api/invoices/${headOffice}`)).status).toBe(404);
    const list = (await c.req('GET', '/api/invoices')).body.items as { branchId: string }[];
    expect(list.every((i) => i.branchId === second)).toBe(true);
  });
});

describe('numbering under load (Gate 3)', () => {
  const COUNT = 1000;

  it('1,000 parallel issues give exactly 1 to 1000, with no gap or duplicate', async () => {
    const C = await makeCompany('inv-load');
    await certify(C.id);
    const u = await makeUser('inv-load', [{ companyId: C.id, role: 'client_admin' }]);
    const drafts = Array.from({ length: COUNT }, () => uuidv7());
    await prisma.invoiceDraft.createMany({
      data: drafts.map((id) => ({ id, companyId: C.id, branchId: C.branchId })),
    });
    await prisma.invoiceDraftItem.createMany({
      data: drafts.map((draftId) => ({
        id: uuidv7(),
        companyId: C.id,
        draftId,
        lineNo: 1,
        description: 'Load item',
        unit: 'pc',
        qty: '1',
        unitPrice: '112',
        priceIncludesVat: true,
        taxType: 'VATABLE' as const,
      })),
    });

    const pool = createPrismaClient({
      role: 'app',
      database: process.env.DB_TEST_NAME,
      connectionLimit: 20,
      // All 1,000 queue for these 20 connections; a slow machine must not fail the test.
      acquireTimeout: 600_000,
    });
    const service = new InvoiceService(new AuditService(), cfg);
    service.txOptions = { isolationLevel: 'ReadCommitted', maxWait: 600_000, timeout: 60_000 };
    const db = tenantClient(pool, C.id);
    const actor = { companyId: C.id, userId: u.id, branchLimit: null };
    const context: RequestContext = {
      requestId: uuidv7(),
      ip: null,
      userAgent: 'load test',
      auth: {
        sessionHash: Buffer.alloc(32),
        user: { id: u.id, email: u.email, name: 'Load test' },
        mfaPassed: true,
        csrfSecret: Buffer.alloc(32),
        stepUpAt: null,
        companyId: C.id,
        roleCode: 'client_admin',
        branchId: null,
        permissions: new Set(),
        platform: null,
        supportGrantId: null,
      },
    };
    try {
      await requestContext.run(context, () =>
        Promise.all(drafts.map((id) => service.issue(db, actor, id))),
      );
    } finally {
      await pool.$disconnect();
    }

    const issued = await prisma.invoice.findMany({
      where: { companyId: C.id },
      select: { serialNumber: true },
      orderBy: { serialNumber: 'asc' },
    });
    expect(issued.map((i) => Number(i.serialNumber))).toEqual(
      Array.from({ length: COUNT }, (_, i) => i + 1),
    );
    const series = await prisma.documentSeries.findUniqueOrThrow({ where: { id: C.seriesId } });
    expect(series.nextNumber).toBe(BigInt(COUNT + 1));
    expect(await prisma.eisDocument.count({ where: { companyId: C.id } })).toBe(COUNT);
    expect((await verifyChain(prisma, C.id)).ok).toBe(true);
  }, 900_000);
});
