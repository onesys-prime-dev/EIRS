import {
  ERRORS,
  type CustomerCategory,
  type DiscountCategory,
  type ErrorCode,
  type ProductFlag,
  type TaxType,
} from '@eirs/shared';

/**
 * Calls the screens' API (/api, same origin). The session cookie is HttpOnly, so the screens never
 * see it; every change sends the per-session CSRF token in X-CSRF-Token (SEC-AU-6). The token is
 * kept in sessionStorage so a page reload in the middle of two-step sign-in still works.
 */
const CSRF_KEY = 'eirs.csrf';

export function setCsrf(token: string | null | undefined): void {
  if (token) sessionStorage.setItem(CSRF_KEY, token);
  else sessionStorage.removeItem(CSRF_KEY);
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode | 'NETWORK',
    message: string,
    readonly field?: string,
    readonly requestId?: string,
  ) {
    super(message);
  }
}

interface ErrorBody {
  error?: { code?: string; message?: string; field?: string; requestId?: string };
}

/** Listeners for "the session has ended" (the app sends the user to the login screen). */
const expiredListeners = new Set<() => void>();
export function onSessionExpired(fn: () => void): () => void {
  expiredListeners.add(fn);
  return () => expiredListeners.delete(fn);
}

export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (method !== 'GET') {
    const csrf = sessionStorage.getItem(CSRF_KEY);
    if (csrf) headers['x-csrf-token'] = csrf;
  }
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
      cache: 'no-store',
    });
  } catch {
    throw new ApiError(
      0,
      'NETWORK',
      'Cannot reach the server. Check the connection and try again.',
    );
  }
  const text = await res.text();
  const data: unknown = text ? JSON.parse(text) : undefined;
  if (!res.ok) {
    const e = (data as ErrorBody | undefined)?.error;
    const code = (e?.code && e.code in ERRORS ? e.code : 'INTERNAL') as ErrorCode;
    if (code === 'AUTH_SESSION_EXPIRED') {
      setCsrf(null);
      for (const fn of expiredListeners) fn();
    }
    throw new ApiError(
      res.status,
      code,
      e?.message ?? ERRORS[code].message,
      e?.field,
      e?.requestId,
    );
  }
  if (data && typeof data === 'object' && 'csrfToken' in data) {
    setCsrf((data as { csrfToken?: string }).csrfToken);
  }
  return data as T;
}

export const get = <T>(path: string) => api<T>('GET', path);
export const post = <T>(path: string, body?: unknown) => api<T>('POST', path, body ?? {});
export const patch = <T>(path: string, body: unknown) => api<T>('PATCH', path, body);
export const del = <T>(path: string) => api<T>('DELETE', path);

/** A message for the user, with the request ID when the server gave one. */
export function errorText(e: unknown): string {
  if (e instanceof ApiError)
    return e.requestId ? `${e.message} (Request ${e.requestId.slice(0, 8)})` : e.message;
  return 'Something went wrong.';
}

// ───────── response types (match apps/api) ─────────

export interface Me {
  user: {
    id: string;
    email: string;
    name: string;
    mfaEnabled: boolean;
    lastLoginAt: string | null;
  };
  memberships: {
    companyId: string;
    companyName: string;
    accessMode: string;
    role: string;
    branchId: string | null;
  }[];
  activeCompanyId: string | null;
  role: string | null;
  branchId: string | null;
  permissions: string[];
  csrfToken: string;
}

export interface Company {
  id: string;
  registeredName: string;
  tradeName: string | null;
  tin: string;
  headOfficeBranchCode: string;
  rdoCode: string;
  addressLine: string;
  barangay: string | null;
  city: string;
  province: string;
  zip: string;
  vatRegistered: boolean;
  businessStyle: string | null;
  ptiNumber: string | null;
  ptiDate: string | null;
  eisCertNumber: string | null;
  acknowledgementCertNo: string | null;
  acknowledgementCertDate: string | null;
  birEnvironment: string;
  accessMode: string;
}

export interface Branch {
  id: string;
  branchCode: string;
  name: string;
  addressLine: string;
  barangay: string | null;
  city: string;
  province: string;
  zip: string;
  isHeadOffice: boolean;
  status: 'active' | 'inactive';
}

export interface Series {
  id: string;
  branchId: string;
  docType: 'INVOICE' | 'CREDIT_MEMO';
  prefix: string;
  padding: number;
  startNumber: string;
  nextNumber: string;
  endNumber: string | null;
  status: 'active' | 'closed';
  firstUsedAt: string | null;
}

export interface UserRow {
  userId: string;
  email: string;
  name: string;
  role: string;
  branchId: string | null;
  membershipStatus: 'active' | 'deactivated';
  userStatus: string;
  mfaEnabled: boolean;
  lastLoginAt: string | null;
}

export interface RolesMatrix {
  permissions: { code: string; description: string; branchScoped: boolean; stepUp: boolean }[];
  roles: { code: string; name: string; permissions: string[] }[];
}

export interface AuditItem {
  seq: string;
  occurredAt: string;
  actorType: string;
  actorName: string;
  roleCode: string | null;
  ip: string | null;
  module: string;
  action: string;
  entityType: string | null;
  entityId: string | null;
  before: unknown;
  after: unknown;
  rowHash: string;
}

export interface SessionRow {
  id: string;
  current: boolean;
  createdAt: string;
  lastSeenAt: string;
  ip: string | null;
  userAgent: string | null;
}

export interface Version {
  name: string;
  version: string;
  release: string;
  mode: string;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface Customer {
  id: string;
  code: string | null;
  name: string;
  /** Masked in lists; in full on the single record. */
  tin: string | null;
  branchCode: string | null;
  addressLine: string | null;
  barangay: string | null;
  city: string | null;
  province: string | null;
  zip: string | null;
  category: CustomerCategory;
  email: string | null;
  status: 'active' | 'inactive';
}

export interface Product {
  id: string;
  code: string;
  description: string;
  unit: string;
  unitPrice: string;
  priceIncludesVat: boolean;
  taxType: TaxType;
  discountFlags: ProductFlag[];
  status: 'active' | 'inactive';
}

export interface InvoiceRow {
  id: string;
  serialNo: string;
  issuedAt: string;
  branchId: string;
  buyerName: string | null;
  totalAmountDue: string;
  status: 'issued' | 'cancelled';
}

export interface DraftRow {
  id: string;
  buyer: string | null;
  lines: number;
  updatedAt: string;
}

export interface DraftOptions {
  branches: { id: string; branchCode: string; name: string }[];
}

export interface Draft {
  id: string;
  status: 'draft' | 'issued' | 'discarded';
  invoiceId: string | null;
  branchId: string;
  customerId: string | null;
  customerName: string | null;
  buyerName: string | null;
  buyerAddress: string | null;
  buyerTin: string | null;
  referencesInvoiceId: string | null;
  referencesSerialNo: string | null;
  notes: string | null;
  lines: {
    productId: string | null;
    description: string;
    unit: string;
    qty: string;
    unitPrice: string;
    priceIncludesVat: boolean;
    taxType: TaxType;
    lineDiscount: string;
  }[];
  claims: {
    category: DiscountCategory;
    idType: string;
    idNumber: string;
    holderName: string;
    childName: string | null;
    diners: number | null;
    lineNos: number[];
  }[];
}

export interface TaxTotals {
  gross: string;
  regularDiscount: string;
  specialDiscount: string;
  vatRemoved: string;
  vatableSales: string;
  vatAmount: string;
  vatExemptSales: string;
  zeroRatedSales: string;
  totalDue: string;
}

export interface TaxPreview {
  lines: { lineNo: number; total: string }[];
  totals: TaxTotals;
  claims: {
    category: DiscountCategory;
    claimIndex: number;
    discount: string;
    notApplied: { lineNo: number; reason: string }[];
  }[];
}

export interface Invoice {
  id: string;
  serialNo: string;
  issuedAt: string;
  status: 'issued' | 'cancelled';
  source: 'screen' | 'api' | 'upload' | 'replacement';
  replaces: { number: string; date: string } | null;
  additionTo: { id: string; serialNo: string } | null;
  unchanged: boolean;
  seller: { name: string; tin: string; address: string; vatRegistered: boolean };
  buyer: { name: string | null; address: string | null; tin: string | null };
  notes: string | null;
  lines: {
    lineNo: number;
    description: string;
    unit: string;
    qty: string;
    unitPrice: string;
    taxType: TaxType;
    discount: string;
    total: string;
    remainingQty: string;
    remainingTotal: string;
  }[];
  memos: {
    id: string;
    serialNo: string;
    issuedAt: string;
    total: string;
    status: 'issued' | 'cancelled';
  }[];
  totals: TaxTotals;
  claims: {
    category: DiscountCategory;
    holderName: string;
    idType: string;
    idNumber: string;
    discount: string;
  }[];
  eisDocuments: { transClass: string; eisUniqueId: string; total: string; status: string }[];
  cancellation: { reason: string; cancelledAt: string } | null;
}

export interface MemoRow {
  id: string;
  serialNo: string;
  issuedAt: string;
  invoiceId: string;
  invoiceSerialNo: string;
  buyerName: string | null;
  total: string;
  status: 'issued' | 'cancelled';
}

interface MemoTotals {
  vatableSales: string;
  vatAmount: string;
  vatExemptSales: string;
  zeroRatedSales: string;
}

export interface Memo {
  id: string;
  serialNo: string;
  issuedAt: string;
  status: 'issued' | 'cancelled';
  unchanged: boolean;
  invoice: { id: string; serialNo: string; buyerName: string | null };
  reasonLabel: string;
  reason: string;
  lines: { lineNo: number; description: string; unit: string; qty: string; total: string }[];
  totals: MemoTotals & { total: string };
  eisDocuments: { transClass: string; eisUniqueId: string; total: string; status: string }[];
  cancellation: { reason: string; cancelledAt: string } | null;
}

export interface MemoPreview {
  lines: { lineNo: number; total: string }[];
  totals: MemoTotals & { totalAmount: string };
}

export interface SalesRow {
  id: string;
  kind: 'invoice' | 'memo';
  serialNo: string;
  at: string;
  buyerName: string | null;
  total: string;
  status: 'issued' | 'cancelled';
}

export interface SalesBucket extends MemoTotals {
  period: string;
  invoiceCount: number;
  memoCount: number;
  cancelledCount: number;
  invoiced: string;
  credited: string;
  net: string;
  specialDiscount: string;
}

export interface SalesSummary {
  rows: SalesBucket[];
  totals: SalesBucket;
}

export interface ReplacementRow {
  id: string;
  branchCode: string;
  manualInvoiceNo: string;
  manualInvoiceDate: string;
  serialNo: string;
  issuedAt: string;
  total: string;
  status: 'issued' | 'cancelled';
}

export interface TaxRates {
  current: string | null;
  items: { id: string; system: boolean; vatRate: string; effectiveFrom: string }[];
}

export interface DiscountRuleRow {
  id: string;
  system: boolean;
  category: DiscountCategory;
  rate: string;
  vatExempt: boolean;
  eligibleFlag: ProductFlag;
  excludedFlags: ProductFlag[];
  capAmount: string | null;
  effectiveFrom: string;
  active: boolean;
  inForce: boolean;
}
