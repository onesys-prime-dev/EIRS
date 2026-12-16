import { randomBytes } from 'node:crypto';
import { hmacSha256, safeEqual } from './hashing.js';

/**
 * API keys (SEC-API-1): eirs_live_<keyId>_<secret> or eirs_test_<keyId>_<secret>.
 * The secret is 32 random bytes; only HMAC-SHA256(pepper, secret) is stored.
 */
const KEY_RE = /^eirs_(live|test)_([a-z0-9]{16})_([A-Za-z0-9_-]{43})$/;
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

export type ApiKeyEnvironment = 'live' | 'test';

export interface NewApiKey {
  /** Shown to the user once, never stored. */
  fullKey: string;
  keyId: string;
  secretHash: Buffer<ArrayBuffer>;
  secretLast4: string;
}

function randomKeyId(): string {
  // Rejection sampling keeps the characters uniform.
  let out = '';
  while (out.length < 16) {
    for (const b of randomBytes(32)) {
      if (b < 252 && out.length < 16) out += ALPHABET[b % 36];
    }
  }
  return out;
}

export function createApiKey(env: ApiKeyEnvironment, pepper: Uint8Array): NewApiKey {
  const keyId = randomKeyId();
  const secret = randomBytes(32).toString('base64url');
  return {
    fullKey: `eirs_${env}_${keyId}_${secret}`,
    keyId,
    secretHash: hmacSha256(pepper, secret),
    secretLast4: secret.slice(-4),
  };
}

export interface ParsedApiKey {
  env: ApiKeyEnvironment;
  keyId: string;
  secret: string;
}

export function parseApiKey(value: string): ParsedApiKey | null {
  const m = KEY_RE.exec(value);
  if (!m) return null;
  return { env: m[1] as ApiKeyEnvironment, keyId: m[2]!, secret: m[3]! };
}

export function verifyApiKeySecret(
  secret: string,
  storedHash: Uint8Array,
  pepper: Uint8Array,
): boolean {
  return safeEqual(hmacSha256(pepper, secret), storedHash);
}
