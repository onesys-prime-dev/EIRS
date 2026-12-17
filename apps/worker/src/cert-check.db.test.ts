/** cert-check and the backup alerts against DB_TEST_NAME. Certificates are made up here. */
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrismaClient, loadEnv, type PrismaClient } from '@eirs/db';
import { runCertCheck, parseCertFiles } from './jobs/cert-check.js';

loadEnv();
let db: PrismaClient;
let dir: string;
const DAY = 86_400_000;
const make = (name: string, days: number) => {
  execFileSync(
    'openssl',
    [
      ...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', `/CN=${name}`],
      ...[
        '-days',
        String(days),
        '-keyout',
        join(dir, `${name}.key`),
        '-out',
        join(dir, `${name}.pem`),
      ],
    ],
    { stdio: 'ignore' },
  );
  return { name, path: join(dir, `${name}.pem`) };
};

beforeAll(async () => {
  db = createPrismaClient({ role: 'app', database: process.env.DB_TEST_NAME, connectionLimit: 2 });
  dir = await mkdtemp(join(tmpdir(), 'eirs-certs-'));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
  await db.$disconnect();
});

describe('cert-check', () => {
  it('warns 30 days ahead, urgently at 7, and when ended, once each; says nothing for a long one', async () => {
    const tag = `c${Date.now()}`;
    const long = make(`${tag}-long`, 400);
    const soon = make(`${tag}-soon`, 20);
    const urgent = make(`${tag}-urgent`, 5);
    const now = new Date();
    const r = await runCertCheck(db, [long, soon, urgent], now);
    expect(r.map((x) => x.state)).toEqual(['ok', 'soon', 'urgent']);
    const mine = () =>
      db.alert.findMany({
        where: { companyId: null, type: 'certificate_expiry', message: { contains: tag } },
      });
    expect((await mine()).map((a) => a.severity).sort()).toEqual(['SEV2', 'SEV3']);
    await runCertCheck(db, [long, soon, urgent], now);
    expect(await mine()).toHaveLength(2);
    // Two months later every one of them has ended.
    const later = new Date(now.getTime() + 60 * DAY);
    const ended = await runCertCheck(db, [soon, urgent], later);
    expect(ended.map((x) => x.state)).toEqual(['ended', 'ended']);
    expect((await mine()).filter((a) => a.message.includes('has ended'))).toHaveLength(2);
  });

  it('says so when a certificate cannot be read', async () => {
    const r = await runCertCheck(db, [
      { name: `bad${Date.now()}`, path: join(dir, 'nothing.pem') },
    ]);
    expect(r[0]?.state).toBe('unreadable');
  });

  it('reads the settings', () => {
    expect(parseCertFiles('web=/a.pem, db=/b.pem')).toEqual([
      { name: 'web', path: '/a.pem' },
      { name: 'db', path: '/b.pem' },
    ]);
    expect(parseCertFiles(undefined)).toEqual([]);
    expect(() => parseCertFiles('nonsense')).toThrow();
  });
});
