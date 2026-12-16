import { describe, expect, it } from 'vitest';
import { PERMISSIONS, ROLES, STEP_UP, BRANCH_SCOPED, type Permission } from './permissions.js';

const role = (code: string) => {
  const r = ROLES.find((x) => x.code === code);
  if (!r) throw new Error(code);
  return new Set<Permission>(r.permissions);
};

describe('permission matrix', () => {
  it('uses only known permissions, without duplicates', () => {
    for (const r of ROLES) {
      expect(new Set(r.permissions).size).toBe(r.permissions.length);
      for (const p of r.permissions) expect(PERMISSIONS).toHaveProperty([p]);
    }
  });

  it('keeps company and platform permissions apart', () => {
    for (const r of ROLES) {
      for (const p of r.permissions) {
        expect(p.startsWith('platform.')).toBe(r.scope === 'platform');
      }
    }
  });

  it('gives the auditor read-only rights', () => {
    const a = role('auditor');
    for (const p of a) expect(p).toMatch(/\.(view|verify|export|download)$/);
  });

  it('only lets the client admin do step-up actions', () => {
    for (const r of ROLES.filter((x) => x.code !== 'client_admin')) {
      for (const p of STEP_UP) expect(r.permissions).not.toContain(p);
    }
  });

  it('matches the table for the encoder', () => {
    const e = role('encoder');
    expect(e.has('invoice.issue')).toBe(true);
    expect(e.has('invoice.cancel')).toBe(false);
    expect(e.has('report.view')).toBe(false);
    for (const p of BRANCH_SCOPED) expect(PERMISSIONS).toHaveProperty([p]);
  });

  it('has no edit or delete permission on issued documents or audit records', () => {
    for (const p of Object.keys(PERMISSIONS)) {
      expect(p).not.toMatch(/^(invoice|memo|audit)\.(edit|delete|update)$/);
    }
  });
});
