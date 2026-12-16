import { describe, expect, it } from 'vitest';
import { LICENSE_GRACE_MS, licenseStatus, type LicenseFacts } from './license.js';

const now = new Date('2026-06-15T00:00:00Z');
const at = (ms: number) => new Date(now.getTime() + ms);
const facts = (over: Partial<LicenseFacts>): LicenseFacts => ({
  expiresAt: at(-1),
  lastCheckOkAt: at(-1),
  refusedAt: null,
  ...over,
});

describe('licenseStatus', () => {
  it('is valid up to the expiry date, whatever the server has said since', () => {
    expect(licenseStatus(facts({ expiresAt: at(0), refusedAt: at(-1) }), now)).toBe('valid');
  });

  it('forgives an unreachable server for 30 days after the last good check', () => {
    expect(licenseStatus(facts({ lastCheckOkAt: at(-LICENSE_GRACE_MS) }), now)).toBe('grace');
    expect(licenseStatus(facts({ lastCheckOkAt: at(-LICENSE_GRACE_MS - 1) }), now)).toBe('lapsed');
  });

  it('is lapsed without a licence, without any good check, or after a refusal', () => {
    expect(licenseStatus(null, now)).toBe('lapsed');
    expect(licenseStatus(facts({ lastCheckOkAt: null }), now)).toBe('lapsed');
    expect(licenseStatus(facts({ refusedAt: at(-1) }), now)).toBe('lapsed');
  });
});
