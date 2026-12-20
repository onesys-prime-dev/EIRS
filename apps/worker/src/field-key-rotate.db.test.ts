/** field-key-rotate against DB_TEST_NAME (S7.7). All data is made up. */
import { randomBytes, randomInt } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decryptField, encryptField, fieldKeyVersion, KeyRing } from '@eirs/crypto';
import { createPrismaClient, loadEnv, type PrismaClient } from '@eirs/db';
import { uuidv7 } from '@eirs/shared';
import { runFieldKeyRotate } from './jobs/field-key-rotate.js';

loadEnv();
const k1 = randomBytes(32);
const k2 = randomBytes(32);
const before = new KeyRing(new Map([[1, k1]]), 1);
const after = new KeyRing(
  new Map([
    [1, k1],
    [2, k2],
  ]),
  2,
);

let db: PrismaClient;
const companyId = uuidv7();
const customerId = uuidv7();
const ctx = { companyId, table: 'customers', column: 'tin', rowId: customerId };

beforeAll(async () => {
  db = createPrismaClient({ role: 'app', database: process.env.DB_TEST_NAME, connectionLimit: 3 });
  await db.company.create({
    data: {
      id: companyId,
      registeredName: 'Rotation Test Co',
      tin: String(randomInt(100_000_000, 999_999_999)),
      headOfficeBranchCode: '00000',
      rdoCode: '050',
      addressLine: 'Line',
      city: 'City',
      province: 'Province',
      zip: '1000',
      vatRegistered: true,
    },
  });
  await db.customer.create({
    data: {
      id: customerId,
      companyId,
      name: 'Made-up customer',
      category: 'business',
      tinEnc: encryptField(before, '123456789', ctx),
    },
  });
});

afterAll(async () => {
  await db.$disconnect();
});

describe('field-key-rotate', () => {
  it('moves stored values to the new key, once', async () => {
    // Other test files' rows are under keys this ring does not have, so only ours is read.
    const none = { findMany: () => Promise.resolve([]) };
    const only = {
      user: none,
      invoiceDraft: none,
      invoiceDraftClaim: none,
      webhook: none,
      invoice: none,
      invoiceDiscountClaim: none,
      birCredential: none,
      birSession: none,
      pendingChange: none,
      customer: {
        findMany: (args: { where: object; orderBy: object; take: number }) =>
          db.customer.findMany({ ...args, where: { AND: [args.where, { companyId }] } }),
        updateMany: (args: Parameters<PrismaClient['customer']['updateMany']>[0]) =>
          db.customer.updateMany(args),
      },
      $transaction: (work: Parameters<PrismaClient['$transaction']>[0]) => db.$transaction(work),
    } as unknown as PrismaClient;

    const first = await runFieldKeyRotate(only, after);
    expect(first).toMatchObject({ activeVersion: 2, rotated: { customers: 1 } });
    const row = await db.customer.findUniqueOrThrow({ where: { id: customerId } });
    expect(fieldKeyVersion(row.tinEnc!)).toBe(2);
    expect(decryptField(after, row.tinEnc!, ctx)).toBe('123456789');
    expect((await runFieldKeyRotate(only, after)).rotated).toEqual({});
  });

  it('counts BIR keys and held changes that stay on an old key', async () => {
    const sealed = encryptField(before, 'x', ctx);
    const one = { findMany: (): Promise<unknown[]> => Promise.resolve([]) };
    let served = false;
    const once = (row: object) => ({
      findMany: () => {
        if (served) return Promise.resolve([]);
        served = true;
        return Promise.resolve([row]);
      },
    });
    const stub = {
      user: one,
      customer: one,
      invoiceDraft: one,
      invoiceDraftClaim: one,
      webhook: one,
      invoice: one,
      invoiceDiscountClaim: one,
      birCredential: once({
        id: uuidv7(),
        appKeyEnc: sealed,
        passwordEnc: sealed,
        signingKeyEnc: sealed,
      }),
      birSession: one,
      pendingChange: one,
      $transaction: (work: Parameters<PrismaClient['$transaction']>[0]) => db.$transaction(work),
    } as unknown as PrismaClient;
    const r = await runFieldKeyRotate(stub, after);
    expect(r.lockedByVersion).toEqual({ '1': 3 });
  });

  it('counts a BIR login key that has not ended and stays on an old key', async () => {
    const one = { findMany: (): Promise<unknown[]> => Promise.resolve([]) };
    let served = false;
    let asked: object | undefined;
    const stub = {
      user: one,
      customer: one,
      invoiceDraft: one,
      invoiceDraftClaim: one,
      webhook: one,
      invoice: one,
      invoiceDiscountClaim: one,
      birCredential: one,
      birSession: {
        findMany: (args: { where: object }) => {
          asked = args.where;
          if (served) return Promise.resolve([]);
          served = true;
          return Promise.resolve([{ id: uuidv7(), sessionKeyEnc: encryptField(before, 'k', ctx) }]);
        },
      },
      pendingChange: one,
      $transaction: (work: Parameters<PrismaClient['$transaction']>[0]) => db.$transaction(work),
    } as unknown as PrismaClient;
    const r = await runFieldKeyRotate(stub, after);
    expect(r.lockedByVersion).toEqual({ '1': 1 });
    // Only logins that have not ended are asked for.
    expect(asked).toMatchObject({ expiresAt: { gt: expect.any(Date) as Date } });
  });
});
