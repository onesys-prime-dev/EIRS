/**
 * Compact JWS (RFC 7515) with RS256 only: RSASSA-PKCS1-v1_5 + SHA-256, as BIR prescribes.
 * The fake server only verifies; signing lives in packages/bir-adapter (with jose).
 */
import { verify, type KeyObject } from 'node:crypto';

const B64URL_RE = /^[A-Za-z0-9_-]*$/;

export function decodeProtectedHeader(jws: string): Record<string, unknown> {
  const [h] = jws.split('.');
  if (!h || !B64URL_RE.test(h)) throw new Error('bad JWS header');
  return JSON.parse(Buffer.from(h, 'base64url').toString('utf8')) as Record<string, unknown>;
}

/** Returns the payload text when the signature is valid RS256, else null. */
export function compactVerify(jws: string, key: KeyObject): string | null {
  const parts = jws.split('.');
  if (parts.length !== 3 || !parts.every((p) => B64URL_RE.test(p))) return null;
  const [h, p, s] = parts as [string, string, string];
  if (decodeProtectedHeader(jws).alg !== 'RS256') return null;
  const ok = verify('sha256', Buffer.from(`${h}.${p}`), key, Buffer.from(s, 'base64url'));
  return ok ? Buffer.from(p, 'base64url').toString('utf8') : null;
}
