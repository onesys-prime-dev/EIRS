/**
 * The content fingerprint of an issued invoice (SEC-IN-4): SHA-256 over canonical JSON of every
 * locked column of the invoice, its lines and its claims. The same function is used when the
 * invoice is written and when it is checked, so it must accept both the values about to be
 * inserted and the values read back.
 *
 * Encrypted columns are hashed as stored, so the check needs no encryption key.
 * Status columns and the hash itself are left out.
 */
import { contentHash } from '@eirs/crypto';
import { Dec, formatQty } from '@eirs/shared';

/** Anything Prisma returns or accepts for a column. */
type Value = string | number | bigint | boolean | Date | Uint8Array | object | null | undefined;
export type ContentRow = Readonly<Record<string, Value>>;

export const INVOICE_HASHED = {
  text: [
    'id',
    'companyId',
    'branchId',
    'docType',
    'serialNumber',
    'serialNo',
    'source',
    'posReference',
    'requestHash',
    'apiClientId',
    'replacesManualInvoiceNo',
    'replacesManualInvoiceDate',
    'saleAt',
    'issuedAt',
    'referencesInvoiceId',
    'sellerRegisteredName',
    'sellerTradeName',
    'sellerBusinessStyle',
    'sellerTin',
    'sellerBranchCode',
    'sellerAddress',
    'sellerVatRegistered',
    'permitNo',
    'permitDate',
    'seriesFrom',
    'seriesTo',
    'customerId',
    'buyerName',
    'buyerAddress',
    'buyerBranchCode',
    'buyerTinEnc',
    'buyerTinBidx',
    'notes',
    'softwareVersion',
    'softwareRelease',
    'createdAt',
    'createdBy',
  ],
  numbers: [
    'grossAmount',
    'regularDiscount',
    'specialDiscount',
    'vatRemoved',
    'vatableSales',
    'vatAmount',
    'vatExemptSales',
    'zeroRatedSales',
    'totalAmountDue',
    'vatRate',
  ],
} as const;

export const ITEM_HASHED = {
  text: [
    'id',
    'lineNo',
    'productId',
    'productCode',
    'description',
    'unit',
    'priceIncludesVat',
    'taxType',
  ],
  numbers: [
    'qty',
    'unitPrice',
    'lineDiscount',
    'specialDiscount',
    'vatableAmount',
    'vatAmount',
    'exemptAmount',
    'zeroRatedAmount',
    'lineTotal',
  ],
} as const;

export const CLAIM_HASHED = {
  text: [
    'id',
    'claimNo',
    'category',
    'idType',
    'idNumberEnc',
    'holderNameEnc',
    'childNameEnc',
    'diners',
    'lineNos',
  ],
  numbers: ['grossAmount', 'discountAmount', 'vatRemoved', 'exemptSales', 'netAmount'],
} as const;

function text(v: Value): unknown {
  if (v === null || v === undefined) return null;
  if (typeof v === 'bigint') return v.toString();
  if (v instanceof Date) return v.toISOString();
  if (v instanceof Uint8Array) return Buffer.from(v).toString('base64');
  return v;
}

/** One spelling per number: "112", "112.00" and Decimal(112) are the same content. */
function number(v: Value): string | null {
  if (v === null || v === undefined) return null;
  // eslint-disable-next-line @typescript-eslint/no-base-to-string -- strings and Prisma Decimals
  return formatQty(new Dec(String(v)));
}

function pick(
  row: ContentRow,
  spec: { text: readonly string[]; numbers: readonly string[] },
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of spec.text) out[k] = text(row[k]);
  for (const k of spec.numbers) out[k] = number(row[k]);
  return out;
}

const byNumber = (key: string) => (a: ContentRow, b: ContentRow) => Number(a[key]) - Number(b[key]);

export function invoiceContentHash(
  invoice: ContentRow,
  items: readonly ContentRow[],
  claims: readonly ContentRow[],
): Buffer<ArrayBuffer> {
  return contentHash({
    invoice: pick(invoice, INVOICE_HASHED),
    items: [...items].sort(byNumber('lineNo')).map((r) => pick(r, ITEM_HASHED)),
    claims: [...claims].sort(byNumber('claimNo')).map((r) => pick(r, CLAIM_HASHED)),
  });
}

/** True when the stored invoice still matches its fingerprint. */
export function invoiceUnchanged(
  invoice: ContentRow & { contentHash: Uint8Array },
  items: readonly ContentRow[],
  claims: readonly ContentRow[],
): boolean {
  return invoiceContentHash(invoice, items, claims).equals(invoice.contentHash);
}

export const MEMO_HASHED = {
  text: [
    'id',
    'companyId',
    'branchId',
    'docType',
    'serialNumber',
    'serialNo',
    'memoType',
    'invoiceId',
    'reasonCode',
    'reason',
    'issuedAt',
    'permitNo',
    'permitDate',
    'seriesFrom',
    'seriesTo',
    'softwareVersion',
    'softwareRelease',
    'createdAt',
    'createdBy',
  ],
  numbers: [
    'regularDiscount',
    'specialDiscount',
    'vatableSales',
    'vatAmount',
    'vatExemptSales',
    'zeroRatedSales',
    'totalAmount',
  ],
} as const;

export const MEMO_ITEM_HASHED = {
  text: ['id', 'lineNo', 'invoiceItemId', 'description', 'unit', 'taxType'],
  numbers: [
    'qty',
    'unitPrice',
    'regularDiscount',
    'specialDiscount',
    'vatableAmount',
    'vatAmount',
    'exemptAmount',
    'zeroRatedAmount',
    'lineTotal',
  ],
} as const;

export function memoContentHash(
  memo: ContentRow,
  items: readonly ContentRow[],
): Buffer<ArrayBuffer> {
  return contentHash({
    memo: pick(memo, MEMO_HASHED),
    items: [...items].sort(byNumber('lineNo')).map((r) => pick(r, MEMO_ITEM_HASHED)),
  });
}

export function memoUnchanged(
  memo: ContentRow & { contentHash: Uint8Array },
  items: readonly ContentRow[],
): boolean {
  return memoContentHash(memo, items).equals(memo.contentHash);
}

/**
 * The fingerprint of one e-document: the invoice's or memo's own fingerprint with the unique ID,
 * class and amounts of this e-document. Written when the e-document is made, checked before it is
 * sent.
 */
export function eisContentHash(e: {
  documentType: string;
  documentHash: string;
  eisUniqueId: string;
  transClass: string;
  sales: string;
  vat: string;
  total: string;
}): Buffer<ArrayBuffer> {
  return contentHash({
    [e.documentType]: e.documentHash,
    eisUniqueId: e.eisUniqueId,
    transClass: e.transClass,
    sales: e.sales,
    vat: e.vat,
    total: e.total,
  });
}
