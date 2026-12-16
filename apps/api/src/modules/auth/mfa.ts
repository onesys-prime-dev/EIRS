import { randomBytes } from 'node:crypto';
import { generateSecret, generateURI, verify } from 'otplib';
import { decryptField, encryptField, hmacSha256, type KeyRing } from '@eirs/crypto';

/**
 * Two-step verification (SEC-AU-3; RFC 6238). The TOTP secret is encrypted (CR-2) and bound to
 * the user's row. A code is accepted once: its time step must be newer than the last one used.
 * Recovery codes: 10, single use, stored as HMAC with the server pepper.
 */
const ctxFor = (userId: string) => ({
  companyId: 'platform',
  table: 'users',
  column: 'mfa_secret',
  rowId: userId,
});

export function newTotpSecret(): string {
  return generateSecret();
}

export function totpUri(secret: string, email: string, issuer = 'EIRS'): string {
  return generateURI({ issuer, label: email, secret });
}

export function sealSecret(ring: KeyRing, userId: string, secret: string): Buffer<ArrayBuffer> {
  return encryptField(ring, secret, ctxFor(userId));
}

export function openSecret(ring: KeyRing, userId: string, sealed: Uint8Array): string {
  return decryptField(ring, sealed, ctxFor(userId));
}

/** Returns the accepted time step, or null. Allows one step of clock drift either side. */
export async function checkTotp(
  secret: string,
  code: string,
  lastStep: bigint | null,
): Promise<bigint | null> {
  if (!/^\d{6}$/.test(code)) return null;
  const r = await verify({ secret, token: code, epochTolerance: 30 });
  if (!r.valid || !('timeStep' in r)) return null;
  const step = BigInt(r.timeStep);
  if (lastStep !== null && step <= lastStep) return null; // replay
  return step;
}

const RC_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

/** Ten codes like "k7m2-q9xa-4tpe" (about 70 bits each). */
export function newRecoveryCodes(): string[] {
  return Array.from({ length: 10 }, () => {
    let s = '';
    for (const b of randomBytes(12)) s += RC_ALPHABET[b % RC_ALPHABET.length];
    return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}`;
  });
}

export function normalizeRecoveryCode(code: string): string {
  return code.toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function recoveryCodeHash(pepper: Uint8Array, code: string): Buffer<ArrayBuffer> {
  return hmacSha256(pepper, `recovery:${normalizeRecoveryCode(code)}`);
}
