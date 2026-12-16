/**
 * Locks and company scoping for master data and tax (Step 2): rates are add-only, discount rules
 * change only their approval, system defaults are read by all companies and written by none.
 */
import { randomInt } from 'node:crypto';
import mariadb, { type Connection } from 'mariadb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidv7 } from '@eirs/shared';
import { createPrismaClient, type PrismaClient } from './client.js';
import { dbTarget, driverOptions, loadEnv } from './env.js';
import { TenantViolation, tenantClient } from './tenant.js';

loadEnv();
const testDb = process.env.DB_TEST_NAME!;
let app: Connection;
let owner: Connection;
let prisma: PrismaClient;

const A = uuidv7();
const B = uuidv7();
const ruleA = uuidv7();
const rateA = uuidv7();

async function refused(conn: Connection, sql: string, params: unknown[], errnos: number[]) {
  let err: { errno?: number } | undefined;
  try {
    await conn.query(sql, params);
  } catch (e) {
    err = e as { errno?: number };
  }
  expect(err, `should be refused: ${sql}`).toBeDefined();
  expect(errnos).toContain(err!.errno);
}

const DENIED = [1142, 1143];
const TRIGGER = [1644];
const CHECK = [3819];

beforeAll(async () => {
  app = await mariadb.createConnection(driverOptions(dbTarget('app', testDb)));
  owner = await mariadb.createConnection(driverOptions(dbTarget('migrator', testDb)));
  prisma = createPrismaClient({ database: testDb, connectionLimit: 3 });
  for (const id of [A, B]) {
    await prisma.company.create({
      data: {
        id,
        registeredName: 'Master Test Co',
        tin: String(randomInt(100_000_000, 999_999_999)),
        headOfficeBranchCode: '00000',
        rdoCode: '050',
        addressLine: 'L',
        city: 'C',
        province: 'P',
        zip: '1000',
        vatRegistered: true,
      },
    });
  }
  await prisma.discountRule.create({
    data: {
      id: ruleA,
      companyId: A,
      category: 'SC',
      rate: '0.2',
      vatExempt: true,
      eligibleFlag: 'sc_pwd_general',
      excludedFlags: [],
      effectiveFrom: new Date('2026-01-01T00:00:00Z'),
    },
  });
  await prisma.taxRate.create({
    data: { id: rateA, companyId: A, vatRate: '0.12', effectiveFrom: new Date('2030-01-01') },
  });
});

afterAll(async () => {
  await app.end();
  await owner.end();
  await prisma.$disconnect();
});

describe('tax locks', () => {
  it('rates cannot be edited or deleted, by grant and by trigger', async () => {
    await refused(app, 'UPDATE tax_rates SET vat_rate = 0.1 WHERE id = ?', [rateA], DENIED);
    await refused(app, 'DELETE FROM tax_rates WHERE id = ?', [rateA], DENIED);
    await refused(owner, 'UPDATE tax_rates SET vat_rate = 0.1 WHERE id = ?', [rateA], TRIGGER);
    await refused(owner, 'DELETE FROM tax_rates WHERE id = ?', [rateA], TRIGGER);
  });

  it('a rule changes only its approval', async () => {
    await refused(app, 'UPDATE discount_rules SET rate = 0.5 WHERE id = ?', [ruleA], DENIED);
    await refused(owner, 'UPDATE discount_rules SET rate = 0.5 WHERE id = ?', [ruleA], TRIGGER);
    await refused(app, 'DELETE FROM discount_rules WHERE id = ?', [ruleA], DENIED);
    await app.query('UPDATE discount_rules SET active = 1 WHERE id = ?', [ruleA]);
  });

  it('system defaults are never active and never change', async () => {
    const [sys] = await owner.query<{ id: string }[]>(
      'SELECT id FROM discount_rules WHERE company_id IS NULL LIMIT 1',
    );
    expect(sys).toBeDefined();
    await refused(app, 'UPDATE discount_rules SET active = 1 WHERE id = ?', [sys!.id], TRIGGER);
    await refused(
      app,
      `INSERT INTO discount_rules (id, company_id, category, rate, vat_exempt, eligible_flag,
         excluded_flags, effective_from, active) VALUES (?, NULL, 'SC', 0.2, 1, 'x', '[]', '2099-01-01', 1)`,
      [uuidv7()],
      TRIGGER,
    );
  });

  it('refuses a rate above 1', async () => {
    await refused(
      app,
      'INSERT INTO tax_rates (id, company_id, vat_rate, effective_from) VALUES (?, ?, 1.2, ?)',
      [uuidv7(), A, '2040-01-01'],
      CHECK,
    );
  });
});

describe('company filter on master data and tax', () => {
  it('reads its own rows and system defaults, never another company', async () => {
    const db = tenantClient(prisma, B);
    const rules = await db.discountRule.findMany();
    expect(rules.some((r) => r.companyId === null)).toBe(true);
    expect(rules.every((r) => r.companyId === null || r.companyId === B)).toBe(true);
    expect(await db.discountRule.findUnique({ where: { id: ruleA } })).toBeNull();
    expect(await db.taxRate.findUnique({ where: { id: rateA } })).toBeNull();
    // A caller's own OR cannot widen the query.
    const widened = await db.discountRule.findMany({
      where: { OR: [{ companyId: B }, { active: true }] },
    });
    expect(widened.every((r) => r.companyId === null || r.companyId === B)).toBe(true);
    await expect(db.discountRule.findMany({ where: { companyId: A } })).rejects.toThrow(
      TenantViolation,
    );
  });

  it("cannot change a default or another company's rule", async () => {
    const db = tenantClient(prisma, B);
    const sys = (await db.discountRule.findFirstOrThrow({ where: { companyId: null } })).id;
    await expect(
      db.discountRule.update({ where: { id: sys }, data: { active: true } }),
    ).rejects.toThrow();
    await expect(
      db.discountRule.update({ where: { id: ruleA }, data: { active: false } }),
    ).rejects.toThrow();
    expect((await prisma.discountRule.findUniqueOrThrow({ where: { id: ruleA } })).active).toBe(
      true,
    );
  });

  it('customers and products are stamped with the company', async () => {
    const db = tenantClient(prisma, B);
    const p = await db.product.create({
      data: {
        id: uuidv7(),
        code: 'X1',
        description: 'X',
        unit: 'pc',
        unitPrice: '10',
        priceIncludesVat: true,
        taxType: 'VATABLE',
        discountFlags: [],
      } as never,
    });
    expect(p.companyId).toBe(B);
    expect(await tenantClient(prisma, A).product.findUnique({ where: { id: p.id } })).toBeNull();
  });
});
