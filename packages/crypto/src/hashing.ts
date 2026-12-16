import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export function sha256(data: string | Uint8Array): Buffer<ArrayBuffer> {
  return createHash('sha256').update(data).digest();
}

export function hmacSha256(key: Uint8Array, data: string | Uint8Array): Buffer<ArrayBuffer> {
  return createHmac('sha256', key).update(data).digest();
}

/** Constant-time comparison of two byte strings of any length. */
export function safeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** 256-bit random token, base64url (session IDs, invite and reset tokens). */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/**
 * Blind index (SEC-CR-3): HMAC-SHA256 with its own key over the normalized value,
 * so encrypted values can be searched for exact matches.
 */
export function blindIndex(key: Uint8Array, normalized: string): Buffer<ArrayBuffer> {
  if (key.length < 32) throw new RangeError('Blind index key must be at least 32 bytes');
  return hmacSha256(key, normalized);
}

/** TINs are compared on digits only (e.g. "123-456-789-00000" → "12345678900000"). */
export function normalizeTin(tin: string): string {
  return tin.replace(/\D/g, '');
}

/**
 * Canonical JSON (RFC 8785 for the values EIRS stores: strings, booleans, null, integers,
 * arrays and objects; money is always a string). Keys sorted by UTF-16 code units.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('Non-finite number in canonical JSON');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  throw new TypeError(`Cannot put ${typeof value} in canonical JSON`);
}

/** SHA-256 over canonical JSON: the content fingerprint of issued documents (SEC-IN-4). */
export function contentHash(value: unknown): Buffer<ArrayBuffer> {
  return sha256(canonicalJson(value));
}
