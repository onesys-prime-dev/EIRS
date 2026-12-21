/**
 * The reports of module 10 (api-and-screens §4). Each gives its columns, the permission it needs
 * and its rows. Column layouts are templates until BIR's prescribed formats are confirmed.
 *
 * Every query goes through the company-filtered client. Amounts are strings with two decimals;
 * a cancelled document is listed with its amounts left blank.
 */
import { decryptField, type KeyRing } from '@eirs/crypto';
import type { PrismaClient, TenantClient } from '@eirs/db';
import type { ReportColumn, ReportRow } from '@eirs/documents';
import {
  DISCOUNT_CATEGORY_NAMES,
  manilaDate,
  type DiscountCategory,
  type Permission,
} from '@eirs/shared';
import { MEMO_REASONS } from '../memos/memo.schema.js';
import { salesBuckets, view } from '../sales/summary.js';

export interface ReportParams {
  from: string;
  to: string;
  start: Date;
  end: Date;
  branchId: string | null;
  period: 'day' | 'month';
}

export interface ReportContext {
  db: TenantClient;
  /** For users only, who are not company records. */
  base: PrismaClient;
  companyId: string;
  keys: KeyRing;
  /** Most rows a report may hold; loaders read one more, to notice there are too many. */
  limit: number;
  /** Branch names by ID. */
  branches: ReadonlyMap<string, string>;
}

export interface ReportDef {
  title: string;
  permission: Permission;
  /** Needs a date range (false: shows things as they are now). */
  dated: boolean;
  /** Can be narrowed to one branch. */
  byBranch: boolean;
  /** Offers totals by day or by month. */
  byPeriod?: boolean;
  columns: readonly ReportColumn[];
  notes: readonly string[];
  load(c: ReportContext, p: ReportParams): Promise<ReportRow[]>;
}

const money = (v: { toFixed(n: number): string }) => v.toFixed(2);

const stamp = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Manila',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
/** "2026-12-16 20:05" in Manila. */
export function manilaStamp(d: Date | null): string {
  if (!d) return '';
  const part = Object.fromEntries(stamp.formatToParts(d).map((x) => [x.type, x.value]));
  return `${part.year}-${part.month}-${part.day} ${part.hour}:${part.minute}`;
}

const text = (key: string, label: string, width = 1): ReportColumn => ({ key, label, width });
const amount = (key: string, label: string): ReportColumn => ({
  key,
  label,
  type: 'money',
  total: true,
});
const count = (key: string, label: string): ReportColumn => ({
  key,
  label,
  type: 'number',
  total: true,
  width: 0.7,
});

const range = (p: ReportParams) => ({ gte: p.start, lt: p.end });
const atBranch = (p: ReportParams) => (p.branchId ? { branchId: p.branchId } : {});
const BLANK = '';

/** Names, numbers and branches of the invoices and memos behind a list of e-documents etc. */
async function documentsByIds(c: ReportContext, ids: string[]) {
  const [invoices, memos] = await Promise.all([
    c.db.invoice.findMany({
      where: { id: { in: ids } },
      select: { id: true, serialNo: true, branchId: true, issuedAt: true, totalAmountDue: true },
    }),
    c.db.memo.findMany({
      where: { id: { in: ids } },
      select: { id: true, serialNo: true, branchId: true, issuedAt: true, totalAmount: true },
    }),
  ]);
  return new Map(
    [
      ...invoices.map((i) => ({ ...i, kind: 'Invoice', total: i.totalAmountDue })),
      ...memos.map((m) => ({ ...m, kind: 'Credit memo', total: m.totalAmount })),
    ].map((d) => [d.id, d]),
  );
}

/** Who did something: a person, or a POS with an API key. */
async function actorNames(c: ReportContext, ids: string[]): Promise<Map<string, string>> {
  const where = { id: { in: [...new Set(ids)] } };
  const [users, keys] = await Promise.all([
    c.base.user.findMany({ where, select: { id: true, name: true } }),
    c.db.apiClient.findMany({ where, select: { id: true, name: true } }),
  ]);
  return new Map([
    ...users.map((u) => [u.id, u.name] as const),
    ...keys.map((k) => [k.id, `API key ${k.name}`] as const),
  ]);
}

const salesSummary: ReportDef = {
  title: 'Sales Summary',
  permission: 'report.view',
  dated: true,
  byBranch: true,
  byPeriod: true,
  columns: [
    text('period', 'Period', 0.9),
    text('branch', 'Branch', 1.3),
    count('invoiceCount', 'Invoices'),
    count('memoCount', 'Memos'),
    count('cancelledCount', 'Cancelled'),
    amount('invoiced', 'Invoiced'),
    amount('credited', 'Credited'),
    amount('net', 'Net sales'),
    amount('vatableSales', 'VATable'),
    amount('vatAmount', 'VAT'),
    amount('vatExemptSales', 'VAT-exempt'),
    amount('zeroRatedSales', 'Zero-rated'),
    amount('specialDiscount', 'Special discounts'),
  ],
  notes: [
    'An invoice counts on the date of the sale, a credit memo on the date it was issued.',
    'Cancelled documents are counted and carry no amounts.',
  ],
  async load(c, p) {
    const { buckets } = await salesBuckets(
      c.db,
      { companyId: c.companyId, start: p.start, end: p.end, branchId: p.branchId },
      (day, branch) => `${p.period === 'month' ? day.slice(0, 7) : day}|${branch}`,
    );
    return [...buckets]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, bucket]) => {
        const [period = '', branchId = ''] = key.split('|');
        const v = view(period, bucket);
        return {
          period,
          branch: c.branches.get(branchId) ?? BLANK,
          invoiceCount: String(v.invoiceCount),
          memoCount: String(v.memoCount),
          cancelledCount: String(v.cancelledCount),
          invoiced: v.invoiced.toString(),
          credited: v.credited.toString(),
          net: v.net.toString(),
          vatableSales: v.vatableSales.toString(),
          vatAmount: v.vatAmount.toString(),
          vatExemptSales: v.vatExemptSales.toString(),
          zeroRatedSales: v.zeroRatedSales.toString(),
          specialDiscount: v.specialDiscount.toString(),
        };
      });
  },
};

const salesBook: ReportDef = {
  title: 'Sales Book (Invoice Register)',
  permission: 'report.view',
  dated: true,
  byBranch: true,
  columns: [
    text('date', 'Date of sale', 0.9),
    text('serialNo', 'Invoice no.', 1.2),
    text('branch', 'Branch'),
    text('buyer', 'Buyer', 1.6),
    amount('vatableSales', 'VATable'),
    amount('vatAmount', 'VAT'),
    amount('vatExemptSales', 'VAT-exempt'),
    amount('zeroRatedSales', 'Zero-rated'),
    amount('discounts', 'Discounts'),
    amount('total', 'Total'),
    text('status', 'Status', 0.8),
    text('remarks', 'Remarks', 1.2),
  ],
  notes: ['Listed in serial order for each branch. Cancelled invoices keep their number.'],
  async load(c, p) {
    const rows = await c.db.invoice.findMany({
      where: { saleAt: range(p), ...atBranch(p) },
      orderBy: [{ branchId: 'asc' }, { serialNumber: 'asc' }],
      take: c.limit + 1,
    });
    return rows.map((i) => {
      const live = i.status === 'issued';
      const value = (v: { toFixed(n: number): string }) => (live ? money(v) : BLANK);
      return {
        date: manilaDate(i.saleAt),
        serialNo: i.serialNo,
        branch: c.branches.get(i.branchId) ?? BLANK,
        buyer: i.buyerName ?? 'Walk-in',
        vatableSales: value(i.vatableSales),
        vatAmount: value(i.vatAmount),
        vatExemptSales: value(i.vatExemptSales),
        zeroRatedSales: value(i.zeroRatedSales),
        discounts: value(i.regularDiscount.plus(i.specialDiscount)),
        total: value(i.totalAmountDue),
        status: live ? 'Issued' : 'Cancelled',
        remarks: i.replacesManualInvoiceNo
          ? `Replaces manual invoice ${i.replacesManualInvoiceNo}`
          : BLANK,
      };
    });
  },
};

/** The record of one kind of special discount (RA 9994, RA 10754, RA 10699, RA 11861). */
function claimBook(
  title: string,
  categories: DiscountCategory[],
  extra: readonly ReportColumn[] = [],
): ReportDef {
  return {
    title,
    permission: 'report.view',
    dated: true,
    byBranch: true,
    columns: [
      text('date', 'Date of sale', 0.9),
      text('serialNo', 'Invoice no.', 1.2),
      text('branch', 'Branch'),
      text('holder', 'Name', 1.6),
      ...extra,
      text('idType', 'ID type', 0.9),
      text('idNumber', 'ID number', 1.2),
      text('kind', 'Discount', 1.1),
      amount('gross', 'Gross'),
      amount('vatRemoved', 'VAT removed'),
      amount('exemptSales', 'VAT-exempt'),
      amount('discount', 'Discount amount'),
      amount('net', 'Net'),
      text('memos', 'Credit memos', 1.1),
    ],
    notes: [
      'Amounts are as invoiced. Credit memos against these invoices are listed by number; ' +
        'see the Credit Memos report for their amounts.',
      'Cancelled invoices are left out.',
    ],
    async load(c, p) {
      const rows = await c.db.invoiceDiscountClaim.findMany({
        where: {
          category: { in: categories },
          invoice: { status: 'issued', saleAt: range(p), ...atBranch(p) },
        },
        include: { invoice: { select: { serialNo: true, saleAt: true, branchId: true } } },
        orderBy: [{ invoice: { saleAt: 'asc' } }, { invoiceId: 'asc' }, { claimNo: 'asc' }],
        take: c.limit + 1,
      });
      const memos = await c.db.memo.findMany({
        where: { invoiceId: { in: rows.map((r) => r.invoiceId) }, status: 'issued' },
        select: { invoiceId: true, serialNo: true },
        orderBy: { serialNo: 'asc' },
      });
      const open = (column: string, rowId: string, value: Uint8Array) =>
        decryptField(c.keys, Buffer.from(value), {
          companyId: c.companyId,
          table: 'invoice_discount_claims',
          column,
          rowId,
        });
      return rows.map((r) => ({
        date: manilaDate(r.invoice.saleAt),
        serialNo: r.invoice.serialNo,
        branch: c.branches.get(r.invoice.branchId) ?? BLANK,
        holder: open('holder_name', r.id, r.holderNameEnc),
        child: r.childNameEnc ? open('child_name', r.id, r.childNameEnc) : BLANK,
        idType: r.idType,
        idNumber: open('id_number', r.id, r.idNumberEnc),
        kind: DISCOUNT_CATEGORY_NAMES[r.category],
        gross: money(r.grossAmount),
        vatRemoved: money(r.vatRemoved),
        exemptSales: money(r.exemptSales),
        discount: money(r.discountAmount),
        net: money(r.netAmount),
        memos: memos
          .filter((m) => m.invoiceId === r.invoiceId)
          .map((m) => m.serialNo)
          .join(', '),
      }));
    },
  };
}

const cancelled: ReportDef = {
  title: 'Cancelled Invoices and Memos',
  permission: 'report.view',
  dated: true,
  byBranch: true,
  columns: [
    text('cancelledAt', 'Cancelled', 1.1),
    text('kind', 'Document', 0.8),
    text('serialNo', 'Number', 1.2),
    text('branch', 'Branch'),
    text('issuedAt', 'Issued', 1.1),
    amount('total', 'Amount'),
    text('reason', 'Reason', 2.2),
    text('by', 'Cancelled by', 1.2),
  ],
  notes: ['The period is the date of cancellation.'],
  async load(c, p) {
    const rows = await c.db.cancellation.findMany({
      where: { cancelledAt: range(p) },
      orderBy: { cancelledAt: 'asc' },
      take: c.limit + 1,
    });
    const [documents, names] = await Promise.all([
      documentsByIds(
        c,
        rows.map((r) => r.documentId),
      ),
      actorNames(
        c,
        rows.map((r) => r.cancelledBy),
      ),
    ]);
    return rows.flatMap((r) => {
      const d = documents.get(r.documentId);
      if (!d || (p.branchId && d.branchId !== p.branchId)) return [];
      return {
        cancelledAt: manilaStamp(r.cancelledAt),
        kind: d.kind,
        serialNo: d.serialNo,
        branch: c.branches.get(d.branchId) ?? BLANK,
        issuedAt: manilaStamp(d.issuedAt),
        total: money(d.total),
        reason: r.reason,
        by: names.get(r.cancelledBy) ?? BLANK,
      };
    });
  },
};

const memoList: ReportDef = {
  title: 'Credit Memos',
  permission: 'report.view',
  dated: true,
  byBranch: true,
  columns: [
    text('date', 'Issued', 0.9),
    text('serialNo', 'Memo no.', 1.2),
    text('branch', 'Branch'),
    text('invoice', 'Invoice no.', 1.2),
    text('buyer', 'Buyer', 1.4),
    text('reason', 'Reason', 2),
    amount('vatableSales', 'VATable'),
    amount('vatAmount', 'VAT'),
    amount('vatExemptSales', 'VAT-exempt'),
    amount('zeroRatedSales', 'Zero-rated'),
    amount('total', 'Total'),
    text('status', 'Status', 0.8),
  ],
  notes: ['Debit memos are not issued by this system.'],
  async load(c, p) {
    const rows = await c.db.memo.findMany({
      where: { issuedAt: range(p), ...atBranch(p) },
      include: { invoice: { select: { serialNo: true, buyerName: true } } },
      orderBy: [{ issuedAt: 'asc' }, { id: 'asc' }],
      take: c.limit + 1,
    });
    return rows.map((m) => {
      const live = m.status === 'issued';
      const value = (v: { toFixed(n: number): string }) => (live ? money(v) : BLANK);
      return {
        date: manilaDate(m.issuedAt),
        serialNo: m.serialNo,
        branch: c.branches.get(m.branchId) ?? BLANK,
        invoice: m.invoice.serialNo,
        buyer: m.invoice.buyerName ?? BLANK,
        reason: `${MEMO_REASONS[m.reasonCode]}: ${m.reason}`,
        vatableSales: value(m.vatableSales),
        vatAmount: value(m.vatAmount),
        vatExemptSales: value(m.vatExemptSales),
        zeroRatedSales: value(m.zeroRatedSales),
        total: value(m.totalAmount),
        status: live ? 'Issued' : 'Cancelled',
      };
    });
  },
};

const auditTrail: ReportDef = {
  title: 'Audit Trail',
  permission: 'audit.view',
  dated: true,
  byBranch: false,
  columns: [
    text('seq', 'No.', 0.5),
    text('at', 'Date and time', 1.1),
    text('user', 'User', 1.6),
    text('role', 'Role', 0.9),
    text('ip', 'IP address', 0.9),
    text('action', 'Action', 1.4),
    text('record', 'Record', 1.6),
    text('before', 'Before', 1.8),
    text('after', 'After', 2.2),
  ],
  notes: [
    'Audit records cannot be changed or deleted. The chain can be checked on the Audit screen.',
  ],
  async load(c, p) {
    const rows = await c.db.auditLog.findMany({
      where: { occurredAt: range(p) },
      orderBy: { seq: 'asc' },
      take: c.limit + 1,
    });
    const json = (v: unknown) => (v === null || v === undefined ? BLANK : JSON.stringify(v));
    return rows.map((r) => ({
      seq: r.seq.toString(),
      at: manilaStamp(r.occurredAt),
      user: r.actorName,
      role: r.roleCode ?? BLANK,
      ip: r.ip ?? BLANK,
      action: r.action,
      record: [r.entityType, r.entityId].filter(Boolean).join(' '),
      before: json(r.beforeJson),
      after: json(r.afterJson),
    }));
  },
};

const EIS_STATUS: Record<string, string> = {
  pending: 'Waiting',
  sending: 'Being sent',
  received: 'Received by BIR',
  registered: 'Accepted',
  retrying: 'Retrying',
  failed_needs_action: 'Failed: needs action',
  cancelled: 'Cancelled: not to be sent',
};

const transmissions: ReportDef = {
  title: 'Transmission Status',
  permission: 'transmission.view',
  dated: true,
  byBranch: true,
  columns: [
    text('date', 'Issued', 1.1),
    text('kind', 'Document', 0.8),
    text('serialNo', 'Number', 1.2),
    text('branch', 'Branch'),
    text('transClass', 'Class', 0.5),
    text('eisUniqueId', 'EIS unique ID', 1.8),
    amount('total', 'Total'),
    text('status', 'Status', 1.2),
    text('birReference', 'BIR reference', 1.2),
    text('receivedAt', 'Received', 1.1),
    text('registeredAt', 'Accepted', 1.1),
  ],
  notes: [
    'Documents are sent to BIR automatically; "Accepted" is the date BIR registered the document.',
  ],
  async load(c, p) {
    const rows = await c.db.eisDocument.findMany({
      where: { createdAt: range(p) },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: c.limit + 1,
    });
    const ids = rows.map((r) => r.documentId);
    const [documents, cancellations] = await Promise.all([
      documentsByIds(c, ids),
      c.db.cancellation.findMany({
        where: { documentId: { in: ids } },
        select: { documentId: true },
      }),
    ]);
    const stopped = new Set(cancellations.map((x) => x.documentId));
    return rows.flatMap((r) => {
      const d = documents.get(r.documentId);
      if (!d || (p.branchId && d.branchId !== p.branchId)) return [];
      return {
        date: manilaStamp(d.issuedAt),
        kind: d.kind,
        serialNo: d.serialNo,
        branch: c.branches.get(d.branchId) ?? BLANK,
        transClass: r.transClass,
        eisUniqueId: r.eisUniqueId,
        total: money(r.totalAmount),
        status:
          r.status === 'pending' && stopped.has(r.documentId)
            ? 'Cancelled: not to be sent'
            : (EIS_STATUS[r.status] ?? r.status),
        birReference: r.birReference ?? BLANK,
        receivedAt: manilaStamp(r.receivedAt),
        registeredAt: manilaStamp(r.registeredAt),
      };
    });
  },
};

const userAccess: ReportDef = {
  title: 'User Access',
  permission: 'user.view',
  dated: false,
  byBranch: false,
  columns: [
    text('name', 'Name', 1.5),
    text('email', 'Email', 2),
    text('role', 'Role'),
    text('branch', 'Branch', 1.2),
    text('access', 'Access', 0.8),
    text('account', 'Account', 0.8),
    text('mfa', 'Two-step', 0.7),
    text('lastLogin', 'Last sign-in', 1.1),
    text('since', 'Member since', 1.1),
  ],
  notes: ['Who has access now (quarterly access review, SEC-AZ-5).'],
  async load(c) {
    const rows = await c.db.userMembership.findMany({
      include: { user: true, role: true },
      orderBy: { createdAt: 'asc' },
      take: c.limit + 1,
    });
    return rows.map((m) => ({
      name: m.user.name,
      email: m.user.email,
      role: m.role.name,
      branch: m.branchId ? (c.branches.get(m.branchId) ?? BLANK) : 'All branches',
      access: m.status,
      account: m.user.status,
      mfa: m.user.mfaEnabledAt ? 'On' : 'Not set up',
      lastLogin: manilaStamp(m.user.lastLoginAt),
      since: manilaStamp(m.createdAt),
    }));
  },
};

export const REPORTS: Readonly<Record<string, ReportDef>> = {
  'sales-summary': salesSummary,
  'sales-book': salesBook,
  'sc-sales': claimBook('Senior Citizen Sales', ['SC', 'SC_BNPC']),
  'pwd-sales': claimBook('PWD Sales', ['PWD', 'PWD_BNPC']),
  'nac-sales': claimBook('National Athletes and Coaches Sales', ['NAC']),
  'sp-sales': claimBook('Solo Parent Sales', ['SP'], [text('child', 'Child', 1.4)]),
  cancelled,
  memos: memoList,
  'audit-trail': auditTrail,
  transmissions,
  'user-access': userAccess,
};
