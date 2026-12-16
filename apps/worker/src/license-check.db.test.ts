/**
 * The daily licence check against DB_TEST_NAME: what it sends, and what it believes of the
 * answer. The licence server is stood in for; keys are made here.
 */
import { generateKeyPairSync } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signLicense, type LicenseData } from '@eirs/crypto';
import { createPrismaClient, loadEnv, type PrismaClient } from '@eirs/db';
import { uuidv7 } from '@eirs/shared';
import { runLicenseCheck, type LicenseCheckOptions } from './jobs/license-check.js';

loadEnv();
const ours = generateKeyPairSync('ed25519');
const theirs = generateKeyPairSync('ed25519');
const DAY = 86_400_000;
const licenseId = `LIC-${uuidv7().slice(-12)}`;

let db: PrismaClient;
let rowId: string;
let sent: { url: string; body: unknown } | null = null;

const file = (days: number, over: Partial<LicenseData> = {}, key = ours.privateKey) =>
  signLicense(key, {
    licenseId,
    customer: 'Sample',
    plan: 'standard',
    maxBranches: 1,
    issuedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + days * DAY).toISOString(),
    ...over,
  });

const options = (answer: () => Response | Promise<Response>): LicenseCheckOptions => ({
  publicKey: ours.publicKey,
  serverUrl: 'https://licenses.example.test',
  installationId: 'install-1',
  version: '1.2.3',
  fetch: (url, init) => {
    sent = { url: (url as URL).href, body: JSON.parse(init!.body as string) };
    return Promise.resolve(answer());
  },
});

const row = () => db.license.findUniqueOrThrow({ where: { id: rowId } });

beforeAll(async () => {
  db = createPrismaClient({ role: 'app', database: process.env.DB_TEST_NAME, connectionLimit: 2 });
  // The newest row is the one in use, and UUIDv7 IDs sort by time.
  rowId = uuidv7();
  await db.license.create({
    data: {
      id: rowId,
      licenseFile: file(-1),
      licenseId,
      plan: 'standard',
      expiresAt: new Date(Date.now() - DAY),
      lastCheckOkAt: new Date(Date.now() - DAY),
      status: 'grace',
    },
  });
});

afterAll(async () => {
  await db.$disconnect();
});

describe('license-check', () => {
  it('keeps the grace period when the server cannot be reached', async () => {
    const r = await runLicenseCheck(
      db,
      options(() => Promise.reject(new Error('offline'))),
    );
    expect(r).toEqual({ outcome: 'unreachable', status: 'grace' });
    expect((await row()).lastCheckAt).not.toBeNull();
  });

  it('sends the licence ID, version and installation, and nothing else', () => {
    expect(sent).toEqual({
      url: 'https://licenses.example.test/v1/check',
      body: { licenseKey: licenseId, version: '1.2.3', installationId: 'install-1' },
    });
  });

  it('takes a renewed file only if we signed it for this licence and installation', async () => {
    const before = (await row()).licenseFile;
    for (const bad of [
      file(365, {}, theirs.privateKey),
      file(365, { licenseId: 'LIC-other' }),
      file(365, { installationId: 'another' }),
    ]) {
      const r = await runLicenseCheck(
        db,
        options(() => Response.json({ license: bad })),
      );
      expect(r.outcome).toBe('bad_answer');
    }
    expect((await row()).licenseFile).toBe(before);

    const r = await runLicenseCheck(
      db,
      options(() => Response.json({ license: file(365, { installationId: 'install-1' }) })),
    );
    expect(r).toEqual({ outcome: 'renewed', status: 'valid' });
    expect((await row()).expiresAt.getTime()).toBeGreaterThan(Date.now() + 300 * DAY);
  });

  it('records a refusal, after which there is no grace', async () => {
    await db.license.update({
      where: { id: rowId },
      data: { licenseFile: file(-1), lastCheckOkAt: new Date() },
    });
    const r = await runLicenseCheck(
      db,
      options(() => Response.json({ status: 'refused' }, { status: 403 })),
    );
    expect(r).toEqual({ outcome: 'refused', status: 'lapsed' });
    expect((await row()).refusedAt).not.toBeNull();
  });
});
