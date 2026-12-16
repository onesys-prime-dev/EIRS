import { generateKeyPairSync, randomInt } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidv7 } from '@eirs/shared';
import { createPrismaClient, type PrismaClient } from './client.js';
import { appendAudit, createAnchor, ensureChainHead, verifyAnchor, verifyChain } from './audit.js';
import { withTxRetry } from './tx.js';
import { loadEnv } from './env.js';
import { TenantViolation, tenantClient } from './tenant.js';

loadEnv();
const database = process.env.DB_TEST_NAME!;
let app: PrismaClient;
let owner: PrismaClient;

async function newCompany(): Promise<string> {
  const id = uuidv7();
  await app.company.create({
    data: {
      id,
      registeredName: 'Audit Test Co',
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
  await ensureChainHead(app, id);
  return id;
}

beforeAll(() => {
  app = createPrismaClient({ database, connectionLimit: 5 });
  owner = createPrismaClient({ role: 'migrator', database, connectionLimit: 2 });
});

afterAll(async () => {
  await app.$disconnect();
  await owner.$disconnect();
});

describe('audit chain', () => {
  it('links rows and verifies', async () => {
    const companyId = await newCompany();
    for (let i = 0; i < 5; i++) {
      await app.$transaction((tx) =>
        appendAudit(tx, {
          companyId,
          actorType: 'user',
          actorId: uuidv7(),
          actorName: 'Tester',
          module: 'test',
          action: 'test.write',
          entityType: 'thing',
          entityId: uuidv7(),
          before: { n: i, when: new Date('2026-01-01T00:00:00Z') },
          after: { n: i + 1, nested: { b: 'x', a: [1, 'two', null] } },
        }),
      );
    }
    const r = await verifyChain(app, companyId);
    expect(r).toMatchObject({ ok: true, checked: 5, lastSeq: '5' });
  });

  it('keeps one gap-free sequence under concurrent appends', async () => {
    const companyId = await newCompany();
    await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        app.$transaction((tx) =>
          appendAudit(tx, {
            companyId,
            actorType: 'system',
            actorName: 'job',
            module: 'test',
            action: `a${i}`,
          }),
        ),
      ),
    );
    expect(await verifyChain(app, companyId)).toMatchObject({ ok: true, checked: 10 });
  });

  it('detects an edited row (triggers disabled only to simulate an attack with full DB access)', async () => {
    const companyId = await newCompany();
    for (let i = 0; i < 3; i++) {
      await app.$transaction((tx) =>
        appendAudit(tx, {
          companyId,
          actorType: 'system',
          actorName: 'job',
          module: 'test',
          action: 'x',
          after: { i },
        }),
      );
    }
    // The app user cannot do this, and triggers stop the schema owner. To prove that verification
    // catches a change made by someone who bypasses both, forge a row directly: insert a fake
    // seq 4 whose hash does not follow from seq 3.
    await app.$executeRaw`INSERT INTO audit_logs (company_id, company_key, seq, occurred_at, actor_type,
      actor_name, module, action, prev_hash, row_hash)
      VALUES (${companyId}, ${companyId}, 4, UTC_TIMESTAMP(3), 'system', 'forger', 'test', 'forged',
        ${Buffer.alloc(32, 1)}, ${Buffer.alloc(32, 2)})`;
    const r = await verifyChain(app, companyId);
    expect(r).toMatchObject({ ok: false, brokenAt: '4' });
  });

  it('signs and verifies an anchor', async () => {
    const companyId = await newCompany();
    await app.$transaction((tx) =>
      appendAudit(tx, {
        companyId,
        actorType: 'system',
        actorName: 'job',
        module: 'test',
        action: 'x',
      }),
    );
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const a = await createAnchor(app, companyId, { id: 'test-key', privateKey }, null);
    expect(a).not.toBeNull();
    expect(verifyAnchor(a!, publicKey)).toBe(true);
    expect(verifyAnchor({ ...a!, seq: '99' }, publicKey)).toBe(false);
  });
});

describe('company filter', () => {
  it('only sees its own company', async () => {
    const a = await newCompany();
    const b = await newCompany();
    for (const [co, code] of [
      [a, '00000'],
      [b, '00000'],
      [b, '00001'],
    ] as const) {
      await owner.branch.create({
        data: {
          id: uuidv7(),
          companyId: co,
          branchCode: code,
          name: 'B',
          addressLine: 'L',
          city: 'C',
          province: 'P',
          zip: '1000',
        },
      });
    }
    const ta = tenantClient(app, a);
    expect(await ta.branch.count()).toBe(1);
    expect(await ta.branch.findMany({ where: { companyId: a } })).toHaveLength(1);
    const bBranch = await owner.branch.findFirst({ where: { companyId: b } });
    expect(await ta.branch.findUnique({ where: { id: bBranch!.id } })).toBeNull();
    expect(await ta.company.findMany()).toHaveLength(1);
    await expect(ta.branch.findMany({ where: { companyId: b } })).rejects.toThrow(TenantViolation);
    await expect(
      ta.branch.update({ where: { id: bBranch!.id }, data: { name: 'stolen' } }),
    ).rejects.toThrow();
    await expect(
      ta.branch.create({
        data: {
          id: uuidv7(),
          companyId: b,
          branchCode: '00009',
          name: 'x',
          addressLine: 'L',
          city: 'C',
          province: 'P',
          zip: '1',
        },
      }),
    ).rejects.toThrow(TenantViolation);
    const made = await ta.branch.create({
      // companyId is filled in by the filter
      data: {
        id: uuidv7(),
        branchCode: '00002',
        name: 'x',
        addressLine: 'L',
        city: 'C',
        province: 'P',
        zip: '1',
      } as never,
    });
    expect(made.companyId).toBe(a);
    await expect(ta.user.findMany({ include: { memberships: true } })).rejects.toThrow(
      TenantViolation,
    );
  });
});

describe('first append on a new chain', () => {
  it('survives concurrent first appends with retry', async () => {
    // A new company whose chain has no head row yet.
    const companyId = uuidv7();
    await app.company.create({
      data: {
        id: companyId,
        registeredName: 'X',
        tin: String(randomInt(100_000_000, 999_999_999)),
        headOfficeBranchCode: '00000',
        rdoCode: '050',
        addressLine: 'L',
        city: 'C',
        province: 'P',
        zip: '1',
        vatRegistered: false,
      },
    });
    await Promise.all(
      Array.from({ length: 5 }, () =>
        withTxRetry(
          () =>
            app.$transaction((tx) =>
              appendAudit(tx, {
                companyId,
                actorType: 'system',
                actorName: 'job',
                module: 't',
                action: 'x',
              }),
            ),
          5,
        ),
      ),
    );
    expect(await verifyChain(app, companyId)).toMatchObject({ ok: true, checked: 5 });
  });
});
