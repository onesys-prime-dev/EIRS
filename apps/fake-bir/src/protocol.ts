/**
 * BIR EIS protocol as the fake server implements it.
 *
 * Confirmed from BIR's API Guide v2.3 / JSON format v2.1 (see docs/research): headers, HMAC-SHA256
 * signing, the authKey / sessionKey / 6-hour token login, RS256 per document, AES-256-CBC with
 * PKCS5 padding and the IV taken from the first 16 characters of the key, 1–100 documents per
 * submission, 1–1,000 lines per document, the EisUniqueId layout, result and error codes, the
 * 10-second sandbox throttle and the 10-minute clock window.
 *
 * Everything marked [A-n] is an assumption listed in docs/fake-bir-assumptions.md, to be checked
 * against BIR's files when they are saved to docs/bir/ (execution-plan S0.10).
 */
import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomInt } from 'node:crypto';

/** [A-1] Paths. `{version}` is optional: the guide's example has none. */
// Anchored patterns with bounded repeats; no catastrophic backtracking.
/* eslint-disable security/detect-unsafe-regex */
export const PATHS = {
  auth: /^\/api(?:\/(v[0-9.]+))?\/authentication$/,
  invoices: /^\/api(?:\/(v[0-9.]+))?\/invoices$/,
  inquiry: /^\/api(?:\/(v[0-9.]+))?\/invoices\/([0-9A-Za-z-]{1,64})\/result$/,
} as const;
/* eslint-enable security/detect-unsafe-regex */

/** Callback path on the taxpayer's server (confirmed: PUT {Taxpayer URL}/api/{version}/receive_invoice_result). */
export const CALLBACK_PATH = '/api/v1/receive_invoice_result';

/** Header names (confirmed). HTTP header names are case-insensitive; Node lower-cases them. */
export const H = {
  accreditationId: 'accreditationid',
  applicationId: 'applicationid',
  datetime: 'datetime',
  authorization: 'authorization',
  authToken: 'authtoken',
} as const;

export const TOKEN_TTL_MS = 6 * 60 * 60 * 1000;
export const CLOCK_WINDOW_MS = 10 * 60 * 1000;
export const SANDBOX_INTERVAL_MS = 10_000;
export const MAX_DOCS_PER_SUBMIT = 100;
export const MAX_LINES_PER_DOC = 1000;

/** Request error codes (confirmed, API Guide v2.3 §7.1.3). */
export const REQUEST_ERRORS = {
  E01: 'Invalid accreditationId',
  E02: 'Invalid applicationId',
  E03: 'Invalid authToken',
  E04: 'Invalid HMAC Signature',
  E05: 'Invalid Datetime',
  E06: 'Expired EIS Key-pair',
  E07: 'Non-whitelisted IP',
  E08: 'Locked Sandbox',
  E11: 'Invalid Request Body JSON',
  E12: 'Invalid eisKeyId',
  E13: 'Expired eisKeyId',
  E14: 'Duplicated submitId',
  E15: 'Invalid submitId',
  E16: 'Not existent result document',
  E17: 'Callback URL is missing',
  E18: 'Invalid Response Body',
  E19: 'Too frequent sandbox requests',
  E21: 'Could not decrypt "data"',
  E22: 'Invalid JSON in "data"',
  E23: 'Invalid User ID or Password',
  E24: 'Invalid authKey',
  E31: 'Invalid Callback Response Body',
  E99: 'Internal Server Error',
} as const;
export type RequestErrorCode = keyof typeof REQUEST_ERRORS;

/** Per-document result codes (confirmed, API Guide v2.3 §7.3.3.7.3). */
export const RESULT_CODES = {
  SUC001: 'Success',
  SYN002: 'Invalid signature',
  SYN003: 'Duplicated EisUniqueId',
  SYN004: 'e-Invoice schema error',
  ERR001: 'Seller TIN error',
  ERR002: 'Issuance datetime error',
  ERR003: 'Transmission datetime error',
  ERR004: 'Total sales / VAT amount error',
  ERR005: 'Code type error',
  ERR006: 'EIS Cert Number error',
  ERR007: 'E-invoice unique ID to be corrected error',
  ERR011: 'Document Type error',
  ERR012: 'Seller Type error',
  ERR013: 'Local Sales of RBEs error',
  ERR014: 'Transaction Classification error',
  ERR015: 'RBE error',
  ERR999: 'Other undefined error',
} as const;
export type ResultCode = keyof typeof RESULT_CODES;

/** Process status of a submission (confirmed). */
export const PROCESS = { completed: '01', processing: '02', failed: '03' } as const;

// ───────── Crypto exactly as BIR prescribes (security-baseline CR-5, recorded exception) ─────────

function aesKey(key: string): { k: Buffer; iv: Buffer } {
  const k = Buffer.from(key, 'utf8');
  if (k.length !== 32) throw new RangeError('AES-256 key must be 32 characters');
  return { k, iv: k.subarray(0, 16) };
}

/** AES-256-CBC, PKCS5 padding, IV = first 16 characters of the key. Base64 out. */
export function aesEncrypt(key: string, plaintext: string): string {
  const { k, iv } = aesKey(key);
  const c = createCipheriv('aes-256-cbc', k, iv);
  return Buffer.concat([c.update(plaintext, 'utf8'), c.final()]).toString('base64');
}

export function aesDecrypt(key: string, b64: string): string {
  const { k, iv } = aesKey(key);
  const d = createDecipheriv('aes-256-cbc', k, iv);
  return Buffer.concat([d.update(Buffer.from(b64, 'base64')), d.final()]).toString('utf8');
}

/** HMAC-SHA256 over datetime + METHOD + path, sent as "Bearer " + base64. */
export function hmacHeader(key: string, datetime: string, method: string, path: string): string {
  const mac = createHmac('sha256', key)
    .update(`${datetime}${method.toUpperCase()}${path}`)
    .digest();
  return `Bearer ${mac.toString('base64')}`;
}

const AUTHKEY_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz@#$%^&*()';

/** Random 32-character key (client authKey, server sessionKey). */
export function randomKey32(): string {
  let s = '';
  for (let i = 0; i < 32; i++) s += AUTHKEY_ALPHABET[randomInt(AUTHKEY_ALPHABET.length)];
  return s;
}

export const AUTHKEY_RE = /^[0-9A-Za-z@#$%^&*()]{32}$/;

/** Philippine time as yyyyMMddHHmmss (confirmed format; Asia/Manila is UTC+8, no DST). */
export function phDatetime(at: Date = new Date()): string {
  const t = new Date(at.getTime() + 8 * 3600_000);
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${t.getUTCFullYear()}${p(t.getUTCMonth() + 1)}${p(t.getUTCDate())}${p(t.getUTCHours())}${p(t.getUTCMinutes())}${p(t.getUTCSeconds())}`;
}

const PH_DT_RE = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/;

/** Parses yyyyMMddHHmmss in Philippine time; null if invalid. */
export function parsePhDatetime(s: string): Date | null {
  const m = PH_DT_RE.exec(s);
  if (!m) return null;
  const [, y, mo, d, h, mi, se] = m.map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const ms = Date.UTC(y, mo - 1, d, h - 8, mi, se);
  const back = new Date(ms + 8 * 3600_000);
  if (back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d || h > 23 || mi > 59 || se > 59) {
    return null;
  }
  return new Date(ms);
}

/** submitId = accreditationId-YYYYMMDD-12 hex (confirmed format). */
export const SUBMIT_ID_RE = /^(\d{8})-(\d{8})-([0-9a-f]{12})$/;

export function newSubmitId(accreditationId: string, at: Date = new Date()): string {
  return `${accreditationId}-${phDatetime(at).slice(0, 8)}-${randomBytes(6).toString('hex')}`;
}

/** EisUniqueId = YYYYMMDD + EIS Cert Number (8) + 8 [A-Z0-9] (confirmed rule, 24 characters). */
export const EIS_UNIQUE_ID_RE = /^(\d{8})(\d{8})([A-Z0-9]{8})$/;

/** ackId, e.g. BIR-20210325154527-E8QN3 (confirmed example). */
export function newAckId(at: Date = new Date()): string {
  let s = '';
  for (let i = 0; i < 5; i++) s += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'[randomInt(36)];
  return `BIR-${phDatetime(at)}-${s}`;
}
