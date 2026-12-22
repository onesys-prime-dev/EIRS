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

/** The error the server sent; a session that has ended is announced on the way. */
function errorFrom(status: number, data: unknown): ApiError {
  const e = (data as ErrorBody | undefined)?.error;
  const code = (e?.code && e.code in ERRORS ? e.code : 'INTERNAL') as ErrorCode;
  if (code === 'AUTH_SESSION_EXPIRED') {
    setCsrf(null);
    for (const fn of expiredListeners) fn();
  }
  return new ApiError(status, code, e?.message ?? ERRORS[code].message, e?.field, e?.requestId);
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
  if (!res.ok) throw errorFrom(res.status, data);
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
  /** Null where no licence applies (our hosted service). */
  license: 'valid' | 'grace' | 'lapsed' | null;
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
    /** The test company: nothing made in it is a real document. */
    sandbox: boolean;
    role: string;
    branchId: string | null;
  }[];
  /** Our own staff (Mode B): the platform role and what it may do. Null for client users. */
  platform: { role: string; permissions: string[] } | null;
  /** Set while staff are inside a client company through an approved support grant. */
  support: {
    grantId: string;
    companyId: string;
    companyName: string;
    accessMode: string;
    sandbox: boolean;
    ticketRef: string;
    endsAt: string;
  } | null;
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
  /** Set when our own staff did this under an approved support grant. */
  supportGrantId: string | null;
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

export interface ReportInfo {
  id: string;
  title: string;
  dated: boolean;
  byBranch: boolean;
  byPeriod: boolean;
}

export interface ReportResult {
  title: string;
  company: { name: string };
  branch: string;
  period: string | null;
  columns: { key: string; label: string; type?: 'money' | 'number' | 'text' }[];
  rows: Record<string, string>[];
  rowCount: number;
  totals: Record<string, string> | null;
  notes: string[];
}

export interface DashboardDay {
  date: string;
  net: string;
}

export interface Dashboard {
  today: string;
  sales: {
    today: { net: string; invoices: number; vat: string };
    month: { net: string; invoices: number; vat: string };
    branches: { id: string; name: string; today: string; month: string }[];
    days: DashboardDay[];
  } | null;
  documents: { waiting: number; failed: number } | null;
  drafts: number | null;
  recent: {
    id: string;
    serialNo: string;
    issuedAt: string;
    buyerName: string | null;
    totalAmountDue: string;
    status: 'issued' | 'cancelled';
  }[];
}

export interface ApiKeyRow {
  id: string;
  branchId: string;
  name: string;
  keyId: string;
  secretLast4: string;
  environment: 'test' | 'live';
  actions: string[];
  ipAllowlist: string[];
  rateLimitPerMin: number;
  expiresAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface SandboxInfo {
  isSandbox: boolean;
  sandbox: { companyId: string; name: string } | null;
}

export interface WebhookRow {
  id: string;
  url: string;
  events: string[];
  allowPrivateNetwork: boolean;
  status: 'active' | 'disabled';
}

export interface DeliveryRow {
  id: string;
  eventType: string;
  status: 'pending' | 'delivered' | 'failed';
  attempts: number;
  responseStatus: number | null;
  createdAt: string;
  deliveredAt: string | null;
}

export interface UploadJob {
  id: string;
  originalName: string;
  status: 'queued' | 'processing' | 'done' | 'failed';
  rowsTotal: number;
  rowsIssued: number;
  rowsRejected: number;
  /** Rows whose sale had already been invoiced; nothing new was made for them. */
  rowsDuplicate: number;
  createdAt: string;
}

export interface UploadDetail extends UploadJob {
  rows: {
    rowNo: number;
    posReference: string;
    status: 'pending' | 'issued' | 'duplicate' | 'rejected';
    invoiceId: string | null;
    serialNo: string | null;
    errorCode: string | null;
    errorMessage: string | null;
  }[];
}

/** Sends a file as the request body. */
export async function uploadFile<T>(path: string, file: Blob): Promise<T> {
  const headers: Record<string, string> = { 'content-type': 'application/octet-stream' };
  const csrf = sessionStorage.getItem(CSRF_KEY);
  if (csrf) headers['x-csrf-token'] = csrf;
  let res: Response;
  try {
    res = await fetch(path, {
      method: 'POST',
      headers,
      body: file,
      credentials: 'same-origin',
      cache: 'no-store',
    });
  } catch {
    throw new ApiError(0, 'NETWORK', 'Cannot send the file. It may be larger than 10 MB.');
  }
  const data: unknown = await res.json().catch(() => undefined);
  if (!res.ok) throw errorFrom(res.status, data);
  return data as T;
}

/** Fetches a file and hands it to the browser to save; an error is shown, not saved. */
export async function download(path: string): Promise<void> {
  const res = await fetch(path, { credentials: 'same-origin', cache: 'no-store' });
  if (!res.ok) throw errorFrom(res.status, await res.json().catch(() => undefined));
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? '';
  a.click();
  URL.revokeObjectURL(url);
}

export const put = <T>(path: string, body: unknown) => api<T>('PUT', path, body);

export type BirEnvironment = 'fake' | 'certification' | 'live';

export interface BirCredentialInfo {
  environment: BirEnvironment;
  version: number;
  applicationId: string;
  userId: string;
  eisKeyId: string;
  validFrom: string | null;
  validTo: string | null;
  createdAt: string;
  secretsSet: boolean;
}

export interface BirSettingsInfo {
  environment: BirEnvironment;
  eisCertNumber: string | null;
  sandbox: boolean;
  callback: { enabled: boolean; url: string };
  allowedEnvironments: BirEnvironment[];
  credentials: BirCredentialInfo[];
}

export interface BirStatus {
  status: 'online' | 'offline' | 'degraded' | 'not_set_up';
  environment: BirEnvironment;
  lastOkAt: string | null;
  waiting: number;
  failed: number;
  oldestWaitingAt: string | null;
  openAlerts: number;
}

export interface TransmissionItem {
  id: string;
  documentType: 'invoice' | 'memo';
  documentId: string;
  serialNo: string | null;
  transClass: string;
  status: string;
  attempts: number;
  nextAttemptAt: string | null;
  createdAt: string;
  registeredAt: string | null;
  receivedAt: string | null;
  lastResultCode: string | null;
  lastResultMessage: string | null;
}

export interface AlertItem {
  id: string;
  type: string;
  severity: 'SEV1' | 'SEV2' | 'SEV3' | 'SEV4';
  message: string;
  createdAt: string;
  acknowledgedAt: string | null;
  resolvedAt: string | null;
}
