/** key-age against DB_TEST_NAME: one reminder a year after a key was first seen. */
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { KeyRing } from '@eirs/crypto';
import { createPrismaClient, loadEnv, type PrismaClient } from '@eirs/db';
import { runKeyAge } from './jobs/key-age.js';

loadEnv();
let db: PrismaClient;
const DAY = 86_400_000;
// A version number no other test uses, so the status row is new.
const VERSION = 9000 + Math.floor(Math.random() * 500);
const ring = new KeyRing(new Map([[VERSION, randomBytes(32)]]), VERSION);

beforeAll(() => {
  db = createPrismaClient({ role: 'app', database: process.env.DB_TEST_NAME, connectionLimit: 2 });
});
afterAll(async () => {
  await db.$disconnect();
});

describe('key-age', () => {
  it('notes the first day, stays quiet for a year, then raises one alert until the key changes', async () => {
    const day0 = new Date();
    const a = await runKeyAge(db, ring, day0);
    expect(a).toMatchObject({ version: VERSION, ageDays: 0, alerted: false });

    const later = await runKeyAge(db, ring, new Date(day0.getTime() + 200 * DAY));
    expect(later.alerted).toBe(false);

    const old = new Date(day0.getTime() + 366 * DAY);
    expect((await runKeyAge(db, ring, old)).alerted).toBe(true);
    expect((await runKeyAge(db, ring, old)).alerted).toBe(false); // already raised
    const open = await db.alert.count({
      where: {
        companyId: null,
        type: 'key_age',
        dedupeKey: `key_age:${VERSION}`,
        resolvedAt: null,
      },
    });
    expect(open).toBe(1);

    // A new key version starts a new count, and the old reminder is resolved.
    const next = new KeyRing(new Map([[VERSION + 1000, randomBytes(32)]]), VERSION + 1000);
    expect(await runKeyAge(db, next, old)).toMatchObject({ ageDays: 0, alerted: false });
    expect(
      await db.alert.count({
        where: {
          companyId: null,
          type: 'key_age',
          dedupeKey: `key_age:${VERSION}`,
          resolvedAt: null,
        },
      }),
    ).toBe(0);
  });
});
