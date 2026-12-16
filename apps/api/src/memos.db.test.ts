/**
 * Step 4 end to end against DB_TEST_NAME: credit memos, replacement e-invoices for manual outage
 * invoices, and the sales views (Gate 4: a memo adjusts totals correctly in the summary).
 * All data is made up.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrismaClient, memoUnchanged, type PrismaClient } from '@eirs/db';
import { manilaDate, Money } from '@eirs/shared';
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

let owner: PrismaClient;
let A: TestCompany;
let B: TestCompany;
let admin: Client;
let other: Client;
let accountant: Client;
let cashier: Client;
let vatable: string;

const today = manilaDate();
const daysAgo = (n: number) => manilaDate(new Date(Date.now() - n * 86_400_000));

const code = (r: { body: Record<string, unknown> }) =>
  (r.body.error as { code?: string } | undefined)?.code;

interface Line {
  lineNo: number;
  total: string;
  remainingQty: string;
  remainingTotal: string;
}

async function ok(c: Client, method: string, path: string, body?: unknown) {
  const r = await c.req(method, path, body);
  expect(r.body.error).toBeUndefined();
  return r.body;
}

async function setUp(label: string): Promise<TestCompany> {
  const company = await makeCompany(label);
  await prisma.company.update({
    where: { id: company.id },
    data: { eisCertNumber: '00000002', acknowledgementCertNo: 'AC-TEST-2' },
  });
  return company;
}

async function newInvoice(c: Client, branchId: string, body: object = {}): Promise<string> {
  const d = await ok(c, 'POST', '/api/drafts', {
    branchId,
    lines: [{ productId: vatable, qty: '3' }],
    ...body,
  });
  return (await ok(c, 'POST', `/api/drafts/${d.id as string}/issue`, {})).invoiceId as string;
}

const view = async (c: Client, id: string) => {
  const b = await ok(c, 'GET', `/api/invoices/${id}`);
  return b as typeof b & { lines: Line[]; memos: { total: string; status: string }[] };
};

const credit = (c: Client, invoiceId: string, lines: object[], extra: object = {}) =>
  c.req('POST', `/api/invoices/${invoiceId}/memos`, {
    reasonCode: 'RETURN',
    reason: 'Made-up return',
    lines,
    ...extra,
  });

beforeAll(async () => {
  await startApp();
  owner = createPrismaClient({ role: 'migrator', database: process.env.DB_TEST_NAME });
  A = await setUp('memo-A');
  B = await setUp('memo-B');
  const users = {
    admin: await makeUser('memo-admin', [{ companyId: A.id, role: 'client_admin' }]),
    other: await makeUser('memo-other', [{ companyId: B.id, role: 'client_admin' }]),
    accountant: await makeUser('memo-acct', [{ companyId: A.id, role: 'accountant' }]),
    cashier: await makeUser('memo-cashier', [{ companyId: A.id, role: 'encoder' }]),
  };
  admin = await signIn(users.admin, A.id);
  other = await signIn(users.other, B.id);
  accountant = await signIn(users.accountant, A.id);
  cashier = await signIn(users.cashier, A.id);
  vatable = (
    await ok(admin, 'POST', '/api/products', {
      code: 'M-1',
      description: 'Memo item',
      unit: 'pc',
      unitPrice: '33.35',
      priceIncludesVat: true,
      taxType: 'VATABLE',
      discountFlags: ['sc_pwd_general'],
    })
  ).id as string;
});

afterAll(async () => {
  await owner?.$disconnect();
  await stopApp();
});

describe('credit memos', () => {
  let invoiceId: string;

  it('need their own number series', async () => {
    invoiceId = await newInvoice(admin, A.branchId);
    const r = await credit(admin, invoiceId, [{ lineNo: 1, qty: '1' }]);
    expect(code(r)).toBe('SERIES_NOT_SET');
    await ok(admin, 'POST', '/api/series', {
      branchId: A.branchId,
      docType: 'CREDIT_MEMO',
      prefix: 'CM-',
      padding: 6,
      startNumber: 1,
    });
  });

  it('return part of a line, and never more than is left', async () => {
    const first = await credit(accountant, invoiceId, [{ lineNo: 1, qty: '1' }]);
    expect(first.body.error).toBeUndefined();
    const memo = await ok(admin, 'GET', `/api/memos/${first.body.memoId as string}`);
    // 3 × 33.35 = 100.05; one of three is 33.35.
    expect(memo).toMatchObject({ serialNo: 'CM-000001', unchanged: true, status: 'issued' });
    expect(memo.totals).toMatchObject({ total: '33.35', vatableSales: '29.78', vatAmount: '3.57' });

    const invoice = await view(admin, invoiceId);
    expect(invoice.lines[0]).toMatchObject({ remainingQty: '2', remainingTotal: '66.70' });

    const eis = await prisma.eisDocument.findFirstOrThrow({
      where: { documentType: 'memo', documentId: first.body.memoId as string },
    });
    const original = await prisma.eisDocument.findFirstOrThrow({
      where: { documentType: 'invoice', documentId: invoiceId },
    });
    expect(eis.originalEisUniqueId).toBe(original.eisUniqueId);

    const tooMany = await credit(admin, invoiceId, [{ lineNo: 1, qty: '3' }]);
    expect(code(tooMany)).toBe('VALIDATION_FAILED');
    const tooMuch = await credit(admin, invoiceId, [{ lineNo: 1, amount: '66.71' }]);
    expect(code(tooMuch)).toBe('VALIDATION_FAILED');
    const noLine = await credit(admin, invoiceId, [{ lineNo: 2, qty: '1' }]);
    expect(code(noLine)).toBe('VALIDATION_FAILED');
  });

  it('can be previewed without saving anything', async () => {
    const before = await prisma.memo.count({ where: { invoiceId } });
    const r = await ok(admin, 'POST', `/api/invoices/${invoiceId}/memos/preview`, {
      lines: [{ lineNo: 1, qty: '2' }],
    });
    expect(r.totals).toMatchObject({ totalAmount: '66.70' });
    expect(await prisma.memo.count({ where: { invoiceId } })).toBe(before);
    const theirs = await other.req('POST', `/api/invoices/${invoiceId}/memos/preview`, {
      lines: [{ lineNo: 1, qty: '1' }],
    });
    expect(theirs.status).toBe(404);
  });

  it('pieces of a line add up exactly to the invoice', async () => {
    const off = await credit(admin, invoiceId, [{ lineNo: 1, amount: '10.00' }], {
      reasonCode: 'PRICE_ADJUSTMENT',
    });
    expect(off.body.error).toBeUndefined();
    const stale = await credit(admin, invoiceId, [{ lineNo: 1, qty: '2' }], {
      expectedTotal: '66.70',
    });
    expect(code(stale)).toBe('TOTALS_MISMATCH');
    await ok(admin, 'POST', `/api/invoices/${invoiceId}/memos`, {
      reasonCode: 'RETURN',
      reason: 'The rest',
      lines: [{ lineNo: 1, qty: '2' }],
      expectedTotal: '56.70',
    });

    const invoice = await view(admin, invoiceId);
    expect(invoice.lines[0]).toMatchObject({ remainingQty: '0', remainingTotal: '0.00' });
    const sum = Money.sum(invoice.memos.map((m) => Money.parse(m.total)));
    expect(sum.toString()).toBe('100.05');
    const inv = await prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
    const memos = await prisma.memo.findMany({ where: { invoiceId } });
    for (const [memoColumn, invoiceColumn] of [
      ['vatableSales', 'vatableSales'],
      ['vatAmount', 'vatAmount'],
    ] as const) {
      const parts = Money.sum(memos.map((m) => Money.parse(m[memoColumn].toFixed(2))));
      expect(parts.toString()).toBe(inv[invoiceColumn].toFixed(2));
    }
  });

  it('reverse a special discount in proportion', async () => {
    const rules = (await admin.req('GET', '/api/tax/discount-rules')).body as unknown as {
      id: string;
      category: string;
      system: boolean;
    }[];
    const sc = rules.find((r) => r.system && r.category === 'SC')!;
    await ok(admin, 'POST', `/api/tax/discount-rules/${sc.id}/approve`, {});
    const id = await newInvoice(admin, A.branchId, {
      claims: [
        {
          category: 'SC',
          idType: 'OSCA ID',
          idNumber: 'OSCA-1',
          holderName: 'Made Up Senior',
          lineNos: [1],
        },
      ],
    });
    const before = await prisma.invoiceItem.findFirstOrThrow({ where: { invoiceId: id } });
    const r = await credit(admin, id, [{ lineNo: 1, qty: '1' }]);
    expect(r.body.error).toBeUndefined();
    const m = await prisma.memo.findUniqueOrThrow({ where: { id: r.body.memoId as string } });
    expect(m.vatAmount.toFixed(2)).toBe('0.00');
    expect(m.vatExemptSales.toFixed(2)).toBe(before.exemptAmount.dividedBy(3).toFixed(2));
    expect(m.specialDiscount.toFixed(2)).toBe(before.specialDiscount.dividedBy(3).toFixed(2));
  });

  it('two at once cannot return the same goods twice', async () => {
    const id = await newInvoice(admin, A.branchId);
    const results = await Promise.all(
      [1, 2, 3, 4, 5].map(() => credit(admin, id, [{ lineNo: 1, qty: '2' }])),
    );
    expect(results.filter((r) => r.body.memoId)).toHaveLength(1);
    const invoice = await view(admin, id);
    expect(invoice.lines[0]).toMatchObject({ remainingQty: '1' });
  });

  it('block cancelling the invoice; a cancelled memo gives the amount back', async () => {
    const id = await newInvoice(admin, A.branchId);
    const memoId = (await credit(admin, id, [{ lineNo: 1, qty: '3' }])).body.memoId as string;
    const refused = await admin.req('POST', `/api/invoices/${id}/cancel`, { reason: 'x' });
    expect(code(refused)).toBe('CONFLICT');

    await ok(accountant, 'POST', `/api/memos/${memoId}/cancel`, { reason: 'Wrong line' });
    const invoice = await view(admin, id);
    expect(invoice.lines[0]).toMatchObject({ remainingQty: '3', remainingTotal: '100.05' });
    const again = await admin.req('POST', `/api/memos/${memoId}/cancel`, { reason: 'x' });
    expect(code(again)).toBe('DOCUMENT_ALREADY_CANCELLED');
    await ok(admin, 'POST', `/api/invoices/${id}/cancel`, { reason: 'Entered twice' });
    const late = await credit(admin, id, [{ lineNo: 1, qty: '1' }]);
    expect(code(late)).toBe('DOCUMENT_ALREADY_CANCELLED');
  });

  it('cannot be cancelled once BIR has it', async () => {
    const id = await newInvoice(admin, A.branchId);
    const memoId = (await credit(admin, id, [{ lineNo: 1, qty: '1' }])).body.memoId as string;
    await prisma.eisDocument.updateMany({
      where: { documentId: memoId },
      data: { status: 'received' },
    });
    const r = await admin.req('POST', `/api/memos/${memoId}/cancel`, { reason: 'x' });
    expect(code(r)).toBe('CANCEL_NOT_ALLOWED');
  });

  it('are locked records with a fingerprint', async () => {
    const found = await prisma.memo.findFirstOrThrow({
      where: { companyId: A.id },
      include: { items: true },
    });
    const { items, ...memo } = found;
    expect(memoUnchanged(memo, items)).toBe(true);
    expect(memoUnchanged({ ...memo, reason: 'Other' }, items)).toBe(false);
    expect(memoUnchanged(memo, [{ ...items[0]!, qty: '9' }])).toBe(false);

    for (const attempt of [
      (db: PrismaClient) => db.$executeRaw`UPDATE memos SET total_amount = 1 WHERE id = ${memo.id}`,
      (db: PrismaClient) => db.$executeRaw`DELETE FROM memos WHERE id = ${memo.id}`,
      (db: PrismaClient) =>
        db.$executeRaw`UPDATE memo_items SET qty = 9 WHERE memo_id = ${memo.id}`,
      (db: PrismaClient) => db.$executeRaw`DELETE FROM memo_items WHERE memo_id = ${memo.id}`,
    ]) {
      await expect(attempt(prisma)).rejects.toThrow(/denied/i);
      await expect(attempt(owner)).rejects.toThrow(/cannot|locked/i);
    }
  });

  it('print as a supplementary document; later copies are marked', async () => {
    const memo = await prisma.memo.findFirstOrThrow({ where: { companyId: A.id } });
    const first = await admin.download(`/api/memos/${memo.id}/pdf`);
    expect([first.status, first.type]).toEqual([200, 'application/pdf']);
    const second = await admin.download(`/api/memos/${memo.id}/pdf`);
    expect(second.bytes.equals(first.bytes)).toBe(false);
    const copies = await prisma.auditLog.findMany({
      where: { entityId: memo.id, action: 'memo.pdf' },
      orderBy: { seq: 'asc' },
    });
    expect(copies.map((a) => (a.afterJson as { copy: string }).copy)).toEqual([
      'original',
      'reprint',
    ]);
  });

  it('stay inside their company, and cashiers cannot issue or cancel them', async () => {
    const memo = await prisma.memo.findFirstOrThrow({ where: { companyId: A.id } });
    expect((await other.req('GET', `/api/memos/${memo.id}`)).status).toBe(404);
    expect((await other.download(`/api/memos/${memo.id}/pdf`)).status).toBe(404);
    const cancel = await other.req('POST', `/api/memos/${memo.id}/cancel`, { reason: 'x' });
    expect(cancel.status).toBe(404);
    expect((await credit(other, invoiceId, [{ lineNo: 1, qty: '1' }])).status).toBe(404);
    expect((await ok(other, 'GET', '/api/memos')).items).toEqual([]);
    expect((await credit(cashier, invoiceId, [{ lineNo: 1, qty: '1' }])).status).toBe(403);
    expect((await cashier.req('POST', `/api/memos/${memo.id}/cancel`, {})).status).toBe(403);
  });

  it('a new invoice can add charges to an earlier one', async () => {
    const first = await newInvoice(admin, A.branchId);
    const second = await newInvoice(admin, A.branchId, { referencesInvoiceId: first });
    const shown = await view(admin, second);
    expect(shown.additionTo).toMatchObject({ id: first });
    const foreign = await other.req('POST', '/api/drafts', {
      branchId: B.branchId,
      referencesInvoiceId: first,
      lines: [
        {
          description: 'x',
          unit: 'pc',
          qty: '1',
          unitPrice: '1',
          priceIncludesVat: true,
          taxType: 'VATABLE',
        },
      ],
    });
    expect(foreign.status).toBe(404);
  });
});

describe('replacements for manual invoices (RMC 98-2026)', () => {
  const body = (manualInvoiceNo: string, date = daysAgo(2)) => ({
    branchId: A.branchId,
    lines: [{ productId: vatable, qty: '1' }],
    manualInvoiceNo,
    manualInvoiceDate: date,
  });

  it('an accountant enters one in a single step, dated on the day of the sale', async () => {
    const made = await ok(accountant, 'POST', '/api/replacements', body('SI-0001'));
    const id = made.invoiceId as string;
    const shown = await view(admin, id);
    expect(shown).toMatchObject({
      source: 'replacement',
      replaces: { number: 'SI-0001', date: daysAgo(2) },
    });
    const row = await prisma.invoice.findUniqueOrThrow({ where: { id } });
    expect(manilaDate(row.saleAt)).toBe(daysAgo(2));
    expect(manilaDate(row.issuedAt)).toBe(today);
    expect(
      await prisma.auditLog.count({ where: { entityId: id, action: 'invoice.replace_manual' } }),
    ).toBe(1);
    const list = (await accountant.req('GET', '/api/replacements')).body as unknown as object[];
    expect(list).toContainEqual(expect.objectContaining({ manualInvoiceNo: 'SI-0001' }));
  });

  it('a manual number is replaced only once, unless the replacement is cancelled', async () => {
    const made = await ok(admin, 'POST', '/api/replacements', body('SI-0002'));
    const drafts = async () =>
      ((await admin.req('GET', '/api/drafts')).body as unknown as []).length;
    const before = await drafts();
    const twice = await admin.req('POST', '/api/replacements', body('si-0002'));
    expect(code(twice)).toBe('CONFLICT');
    expect(await drafts()).toBe(before);

    await ok(admin, 'POST', `/api/invoices/${made.invoiceId as string}/cancel`, {
      reason: 'Typed wrongly',
    });
    await ok(admin, 'POST', '/api/replacements', body('SI-0002'));
  });

  it('cannot be dated in the future, and needs its own permission', async () => {
    const future = manilaDate(new Date(Date.now() + 2 * 86_400_000));
    const r = await admin.req('POST', '/api/replacements', body('SI-0003', future));
    expect(code(r)).toBe('VALIDATION_FAILED');
    expect((await cashier.req('POST', '/api/replacements', body('SI-0004'))).status).toBe(403);
    expect((await cashier.req('GET', '/api/replacements')).status).toBe(403);
    expect((await other.req('POST', '/api/replacements', body('SI-0005'))).status).toBe(404);
  });
});

describe('sales views (Gate 4)', () => {
  let C: TestCompany;
  let c: Client;
  const old = daysAgo(5);

  interface Row {
    period: string;
    invoiceCount: number;
    memoCount: number;
    cancelledCount: number;
    invoiced: string;
    credited: string;
    net: string;
    vatableSales: string;
    vatAmount: string;
  }

  const summary = async (who: Client, from: string, to: string, period = 'day') =>
    (await ok(
      who,
      'GET',
      `/api/sales/summary?from=${from}&to=${to}&period=${period}`,
    )) as unknown as {
      rows: Row[];
      totals: Row;
    };

  beforeAll(async () => {
    C = await setUp('sales-C');
    const u = await makeUser('sales-admin', [{ companyId: C.id, role: 'client_admin' }]);
    c = await signIn(u, C.id);
    await ok(c, 'POST', '/api/series', {
      branchId: C.branchId,
      docType: 'CREDIT_MEMO',
      prefix: 'CM-',
      padding: 6,
      startNumber: 1,
    });
    const line = {
      description: 'Sale',
      unit: 'pc',
      qty: '1',
      unitPrice: '112',
      priceIncludesVat: true,
      taxType: 'VATABLE',
    };
    const make = async () => {
      const d = await ok(c, 'POST', '/api/drafts', { branchId: C.branchId, lines: [line] });
      return (await ok(c, 'POST', `/api/drafts/${d.id as string}/issue`, {})).invoiceId as string;
    };
    const first = await make();
    await make();
    const cancelled = await make();
    await ok(c, 'POST', `/api/invoices/${cancelled}/cancel`, { reason: 'x' });
    await ok(c, 'POST', `/api/invoices/${first}/memos`, {
      reasonCode: 'PRICE_ADJUSTMENT',
      reason: 'Half off',
      lines: [{ lineNo: 1, amount: '56.00' }],
    });
    // Dated at midnight Manila time, which is the previous day in UTC.
    await ok(c, 'POST', '/api/replacements', {
      branchId: C.branchId,
      lines: [line],
      manualInvoiceNo: 'M-1',
      manualInvoiceDate: old,
    });
  });

  it('a memo takes away from the day it is issued; cancelled invoices carry no amounts', async () => {
    const s = await summary(c, today, today);
    expect(s.rows).toHaveLength(1);
    expect(s.rows[0]).toMatchObject({
      period: today,
      invoiceCount: 2,
      memoCount: 1,
      cancelledCount: 1,
      invoiced: '224.00',
      credited: '56.00',
      net: '168.00',
      vatableSales: '150.00',
      vatAmount: '18.00',
    });
  });

  it('counts a replacement on the Manila day of the sale', async () => {
    const s = await summary(c, old, old);
    expect(s.rows.map((r) => [r.period, r.net])).toEqual([[old, '112.00']]);
    expect((await summary(c, daysAgo(6), daysAgo(6))).rows).toEqual([]);
    const all = await summary(c, old, today, 'month');
    expect(all.totals.net).toBe('280.00');
    expect(all.rows.every((r) => /^\d{4}-\d\d$/.test(r.period))).toBe(true);
  });

  it('lists invoices and memos together, page by page', async () => {
    const seen: { kind: string; total: string; serialNo: string }[] = [];
    let cursor = '';
    for (let page = 0; page < 10; page++) {
      const r = await ok(
        c,
        'GET',
        `/api/sales?from=${old}&to=${today}&limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      );
      seen.push(...(r.items as typeof seen));
      if (!r.nextCursor) break;
      cursor = r.nextCursor as string;
    }
    expect(seen).toHaveLength(5);
    expect(new Set(seen.map((x) => x.serialNo)).size).toBe(5);
    expect(seen.filter((x) => x.kind === 'memo').map((x) => x.total)).toEqual(['-56.00']);
    expect(seen.at(-1)).toMatchObject({ kind: 'invoice', total: '112.00' });
  });

  it('show another company nothing of it, and not cashiers', async () => {
    const mine = await summary(other, old, today);
    expect(mine.rows).toEqual([]);
    expect((await other.req('GET', `/api/sales?from=${old}&to=${today}`)).body.items).toEqual([]);
    expect((await cashier.req('GET', `/api/sales?from=${old}&to=${today}`)).status).toBe(403);
    const long = await c.req('GET', `/api/sales/summary?from=2020-01-01&to=${today}&period=day`);
    expect(long.status).toBe(422);
  });
});
