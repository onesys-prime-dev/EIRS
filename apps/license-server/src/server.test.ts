/** Our licence server: who it renews, and that it says no to everyone else the same way. */
import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readLicense } from '@eirs/crypto';
import { LicenseBook, type LicenseRecord } from './licenses.js';
import { createLicenseServer } from './server.js';

const keys = generateKeyPairSync('ed25519');
let dir: string;
let book: LicenseBook;
let server: ReturnType<typeof createLicenseServer>;
let url: string;

const record = (licenseId: string, over: Partial<LicenseRecord> = {}): LicenseRecord => ({
  licenseId,
  customer: 'Sample',
  plan: 'standard',
  maxBranches: 3,
  issuedAt: new Date().toISOString(),
  paidUntil: new Date(Date.now() + 30 * 86_400_000).toISOString(),
  cancelled: false,
  installationId: null,
  lastSeenAt: null,
  lastVersion: null,
  ...over,
});

const check = async (body: unknown) => {
  const r = await fetch(`${url}/v1/check`, {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: r.status, body: (await r.json()) as { license?: string } };
};
const ask = (licenseKey: string, installationId = 'install-1') =>
  check({ licenseKey, version: '1.0.0', installationId });

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'eirs-lic-'));
  book = new LicenseBook(join(dir, 'licenses.json'));
  await book.change((all) =>
    all.push(
      record('LIC-good'),
      record('LIC-unpaid', { paidUntil: new Date(Date.now() - 1000).toISOString() }),
      record('LIC-cancelled', { cancelled: true }),
    ),
  );
  server = createLicenseServer(book, keys.privateKey);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((r) => server.close(r));
  await rm(dir, { recursive: true, force: true });
});

describe('licence server', () => {
  it('renews a paid licence with a file bound to the installation', async () => {
    const r = await ask('LIC-good');
    expect(r.status).toBe(200);
    expect(readLicense(keys.publicKey, r.body.license!)).toMatchObject({
      licenseId: 'LIC-good',
      maxBranches: 3,
      installationId: 'install-1',
    });
    const [saved] = await book.all();
    expect(saved).toMatchObject({ installationId: 'install-1', lastVersion: '1.0.0' });
  });

  it('gives one refusal for unknown, unpaid, cancelled and copied', async () => {
    for (const r of [
      await ask('LIC-nobody'),
      await ask('LIC-unpaid'),
      await ask('LIC-cancelled'),
      await ask('LIC-good', 'a-second-server'),
    ]) {
      expect(r).toEqual({ status: 403, body: { status: 'refused' } });
    }
  });

  it('rejects anything malformed or large', async () => {
    expect((await check('not json')).status).toBe(400);
    expect((await check({ licenseKey: 'a b', version: '1', installationId: 'i' })).status).toBe(
      400,
    );
    expect((await check('x'.repeat(5000))).status).toBe(400);
    expect((await fetch(`${url}/v1/list`)).status).toBe(404);
  });
});
