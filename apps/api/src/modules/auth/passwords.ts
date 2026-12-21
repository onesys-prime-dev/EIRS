import { readFileSync } from 'node:fs';
import { hash, verify } from '@node-rs/argon2';
import { AppError } from '@eirs/shared';

/**
 * Password hashing (SEC-AU-1): Argon2id, m = 19 MiB, t = 2, p = 1 (OWASP minimum); the encoded
 * hash carries its parameters, so they can be raised later and old hashes still verify.
 * Rules (SEC-AU-2, NIST SP 800-63B-4): 12–128 characters, any characters, no forced mixes,
 * refused if on the common-password list or containing the user's email, name, or any part of the
 * name (first name, surname) of four characters or more.
 */
const ARGON = {
  algorithm: 2 /* Argon2id */,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;
export const MIN_LENGTH = 12;
export const MAX_LENGTH = 128;

let common: Set<string> | null = null;
function commonPasswords(): Set<string> {
  if (!common) {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed path to the bundled list
    const text = readFileSync(
      new URL('../../../assets/common-passwords.txt', import.meta.url),
      'utf8',
    );
    common = new Set(
      text
        .split('\n')
        .map((l) => l.trim().toLowerCase())
        .filter(Boolean),
    );
  }
  return common;
}

export function normalizePassword(p: string): string {
  return p.normalize('NFKC');
}

/** Throws PASSWORD_WEAK with the reason in the message. */
export function checkPasswordRules(password: string, user: { email: string; name?: string }): void {
  const p = normalizePassword(password);
  const len = [...p].length;
  if (len < MIN_LENGTH)
    throw new AppError('PASSWORD_WEAK', 'password', `Use at least ${MIN_LENGTH} characters.`);
  if (len > MAX_LENGTH)
    throw new AppError('PASSWORD_WEAK', 'password', `Use at most ${MAX_LENGTH} characters.`);
  const lower = p.toLowerCase();
  if (commonPasswords().has(lower)) {
    throw new AppError('PASSWORD_WEAK', 'password', 'This password is too common. Choose another.');
  }
  const local = user.email.split('@')[0]?.toLowerCase() ?? '';
  const name = normalizePassword(user.name ?? '').toLowerCase();
  const banned = [local, name, ...name.split(/[^\p{L}\p{M}\p{N}]+/u)];
  if (banned.some((word) => [...word].length >= 4 && lower.includes(word))) {
    throw new AppError(
      'PASSWORD_WEAK',
      'password',
      'Do not use your name or email in the password.',
    );
  }
  if (/^(.)\1+$/.test(p))
    throw new AppError('PASSWORD_WEAK', 'password', 'Do not repeat one character.');
}

export function hashPassword(password: string): Promise<string> {
  return hash(normalizePassword(password), ARGON);
}

export function verifyPassword(encoded: string, password: string): Promise<boolean> {
  return verify(encoded, normalizePassword(password)).catch(() => false);
}

/** Verified against when the email is unknown, so timing does not reveal which emails exist. */
let dummy: Promise<string> | null = null;
export function dummyHash(): Promise<string> {
  dummy ??= hash('not-a-real-password-for-timing-only', ARGON);
  return dummy;
}
