/**
 * BIR EIS protocol, API Guide v2.3 / JSON format v2.1 (docs/fake-bir-assumptions.md lists what is
 * confirmed and what is assumed). Everything BIR-specific lives in this package (system-design §8).
 *
 * The crypto here is what BIR prescribes, not what we would choose: AES-256-CBC with the IV taken
 * from the first 16 characters of the key (security-baseline CR-5, a recorded exception contained
 * in this file) and HMAC-SHA256 request signatures.
 */
import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomInt } from 'node:crypto';

export const TOKEN_RENEW_MARGIN_MS = 10 * 60 * 1000;
export const CLOCK_WINDOW_MS = 10 * 60 * 1000;
export const MAX_DOCS_PER_SUBMIT = 100;
export const MAX_LINES_PER_DOC = 1000;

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

/** Random 32-character key sent encrypted at login; BIR answers under it. */
export function randomAuthKey(): string {
  let s = '';
  for (let i = 0; i < 32; i++) s += AUTHKEY_ALPHABET[randomInt(AUTHKEY_ALPHABET.length)];
  return s;
}

const p2 = (n: number) => String(n).padStart(2, '0');

/** Philippine time as yyyyMMddHHmmss (Asia/Manila is UTC+8, no daylight saving). */
export function phDatetime(at: Date): string {
  const t = new Date(at.getTime() + 8 * 3600_000);
  return `${t.getUTCFullYear()}${p2(t.getUTCMonth() + 1)}${p2(t.getUTCDate())}${p2(t.getUTCHours())}${p2(t.getUTCMinutes())}${p2(t.getUTCSeconds())}`;
}

const PH_DT_RE = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/;

/** Parses yyyyMMddHHmmss in Philippine time; null if it is not a real time. */
export function parsePhDatetime(s: string): Date | null {
  const m = PH_DT_RE.exec(s);
  if (!m) return null;
  const [y, mo, d, h, mi, se] = m.slice(1).map(Number) as [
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

/** Issue time in an e-document: `YYYY-MM-DD HH:mm:ss`, Philippine time [A-5]. */
export function phIssueDtm(at: Date): string {
  const t = phDatetime(at);
  return `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)} ${t.slice(8, 10)}:${t.slice(10, 12)}:${t.slice(12, 14)}`;
}

/** submitId = EIS Cert Number-YYYYMMDD-12 hex. Made before sending and stored, so a lost reply can be asked about. */
export function newSubmitId(accreditationId: string, at: Date): string {
  return `${accreditationId}-${phDatetime(at).slice(0, 8)}-${randomBytes(6).toString('hex')}`;
}
