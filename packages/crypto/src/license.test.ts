import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { readLicense, signLicense, type LicenseData } from './license.js';

const keys = generateKeyPairSync('ed25519');
const other = generateKeyPairSync('ed25519');
const data: LicenseData = {
  licenseId: 'LIC-1',
  customer: 'Sample',
  plan: 'standard',
  maxBranches: 2,
  issuedAt: '2026-01-01T00:00:00.000Z',
  expiresAt: '2027-01-01T00:00:00.000Z',
};

/** A file with a good signature over whatever is in it. */
const signed = (payload: string) => {
  const body = `EIRS1.${Buffer.from(payload).toString('base64url')}`;
  return `${body}.${sign(null, Buffer.from(body), keys.privateKey).toString('base64url')}`;
};

describe('licence file', () => {
  it('reads back what was signed, ignoring surrounding space', () => {
    expect(readLicense(keys.publicKey, `\n${signLicense(keys.privateKey, data)}\n`)).toEqual(data);
  });

  it('refuses another key, a cut or extended file and another format', () => {
    const file = signLicense(keys.privateKey, data);
    for (const bad of [
      signLicense(other.privateKey, data),
      file.slice(0, -4),
      `${file}.x`,
      file.replace('EIRS1', 'EIRS2'),
      '',
    ]) {
      expect(readLicense(keys.publicKey, bad)).toBeNull();
    }
  });

  it('refuses a signed file that is not complete', () => {
    for (const bad of [
      'not json',
      JSON.stringify({ ...data, maxBranches: 0 }),
      JSON.stringify({ ...data, expiresAt: 'soon' }),
      JSON.stringify({ ...data, licenseId: undefined }),
    ]) {
      expect(readLicense(keys.publicKey, signed(bad))).toBeNull();
    }
  });
});
