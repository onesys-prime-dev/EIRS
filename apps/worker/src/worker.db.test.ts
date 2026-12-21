/**
 * audit-anchor and audit-verify against DB_TEST_NAME (SEC-AL-2, AL-3). Each test works on its own
 * new company's chain, because other test files leave deliberately broken chains behind.
 */
import { generateKeyPairSync, randomBytes, randomInt } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  appendAudit,
  createPrismaClient,
  ensureChainHead,
  loadEnv,
  verifyAnchor,
  type AnchorRecord,
  type PrismaClient,
} from '@eirs/db';
import { KeyRing } from '@eirs/crypto';
import { uuidv7 } from '@eirs/shared';
import type { WorkerConfig } from './config.js';
import { runAuditAnchor } from './jobs/audit-anchor.js';
import { runAuditVerify } from './jobs/audit-verify.js';
import { runCleanup } from './jobs/cleanup.js';

loadEnv();
let db: PrismaClient;
let cfg: WorkerConfig;

async function companyWithChain(entries: number): Promise<string> {
  const id = uuidv7();
  await db.company.create({
    data: {
      id,
      registeredName: 'Worker Test Co',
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
  await ensureChainHead(db, id);
  for (let i = 0; i < entries; i++) {
    await db.$transaction((tx) =>
      appendAudit(tx, {
        companyId: id,
        actorType: 'system',
        actorName: 'test',
        module: 'test',
        action: `a${i}`,
      }),
    );
  }
  return id;
}

beforeAll(async () => {
  db = createPrismaClient({ role: 'app', database: process.env.DB_TEST_NAME, connectionLimit: 3 });
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  cfg = {
    mode: 'A',
    fieldKeys: KeyRing.fromEnv(randomBytes(32).toString('base64')),
    anchorDir: await mkdtemp(join(tmpdir(), 'eirs-anchors-')),
    anchorKey: { id: `test-${uuidv7()}`, privateKey, publicKey },
    license: null,
    version: '0.1.0',
    certFiles: [],
    bir: { urls: {}, ntpServer: '', production: false },
  };
});

afterAll(async () => {
  await rm(cfg.anchorDir, { recursive: true, force: true });
  await db.$disconnect();
});

describe('audit-anchor', () => {
  it('signs a sound chain and writes the anchor outside the database', async () => {
    const id = await companyWithChain(3);
    const now = new Date('2026-12-16T16:30:00Z');
    const r = await runAuditAnchor(db, cfg, { keys: [id], now });
    expect(r.problems).toEqual([]);
    expect(r.anchors).toHaveLength(1);
    expect(r.anchors[0]).toMatchObject({ companyKey: id, seq: '3' });

    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the file the job just wrote in a temp folder
    const lines = (await readFile(r.file, 'utf8')).trim().split('\n');
    const fromFile = JSON.parse(lines.at(-1)!) as AnchorRecord;
    expect(fromFile).toEqual(r.anchors[0]);
    expect(verifyAnchor(fromFile, cfg.anchorKey.publicKey)).toBe(true);
    expect(await db.auditAnchor.count({ where: { companyKey: id } })).toBe(1);
  });

  it('skips a chain with no entries', async () => {
    const id = await companyWithChain(0);
    const r = await runAuditAnchor(db, cfg, { keys: [id] });
    expect(r.anchors).toEqual([]);
    expect(r.problems).toEqual([]);
  });

  it('refuses to sign a broken chain', async () => {
    const id = await companyWithChain(2);
    // A forged row whose hash does not follow from row 2 (the app user may insert audit rows).
    await db.$executeRaw`INSERT INTO audit_logs (company_id, company_key, seq, occurred_at, actor_type,
      actor_name, module, action, prev_hash, row_hash)
      VALUES (${id}, ${id}, 3, UTC_TIMESTAMP(3), 'system', 'forger', 'test', 'forged',
        ${Buffer.alloc(32, 1)}, ${Buffer.alloc(32, 2)})`;
    const r = await runAuditAnchor(db, cfg, { keys: [id] });
    expect(r.anchors).toEqual([]);
    expect(r.problems).toEqual([
      { companyKey: id, reason: 'link to previous row broken', at: '3' },
    ]);
    expect(await db.auditAnchor.count({ where: { companyKey: id } })).toBe(0);
  });
});

describe('audit-verify', () => {
  it('passes a sound, anchored chain', async () => {
    const id = await companyWithChain(4);
    await runAuditAnchor(db, cfg, { keys: [id] });
    await db.$transaction((tx) =>
      appendAudit(tx, {
        companyId: id,
        actorType: 'system',
        actorName: 'test',
        module: 'test',
        action: 'after',
      }),
    );
    expect(await runAuditVerify(db, cfg, { keys: [id] })).toEqual({ checked: 1, problems: [] });
  });

  it('reports an anchor whose signature is not valid', async () => {
    const id = await companyWithChain(2);
    await runAuditAnchor(db, cfg, { keys: [id] });
    const head = await db.auditChainHead.findUniqueOrThrow({ where: { companyKey: id } });
    await db.auditAnchor.create({
      data: {
        id: uuidv7(),
        companyKey: id,
        seq: head.lastSeq,
        rowHash: head.lastHash,
        signature: Buffer.alloc(64, 7),
        keyId: cfg.anchorKey.id,
        anchoredAt: new Date(Date.now() + 60_000),
      },
    });
    const r = await runAuditVerify(db, cfg, { keys: [id] });
    expect(r.problems).toEqual([{ companyKey: id, reason: 'anchor signature not valid', at: '2' }]);
  });

  it('reports a forged row', async () => {
    const id = await companyWithChain(1);
    await db.$executeRaw`INSERT INTO audit_logs (company_id, company_key, seq, occurred_at, actor_type,
      actor_name, module, action, prev_hash, row_hash)
      VALUES (${id}, ${id}, 2, UTC_TIMESTAMP(3), 'system', 'forger', 'test', 'forged',
        ${Buffer.alloc(32, 1)}, ${Buffer.alloc(32, 2)})`;
    const r = await runAuditVerify(db, cfg, { keys: [id] });
    expect(r.problems.map((p) => p.reason)).toContain('link to previous row broken');
    // It is raised as an alert the company sees, once however often the check runs.
    await runAuditVerify(db, cfg, { keys: [id] });
    const alerts = await db.alert.findMany({ where: { companyId: id } });
    expect(alerts.map((a) => [a.type, a.severity])).toEqual([['audit_chain_broken', 'SEV1']]);
    expect(alerts[0]!.message).toContain('at entry 2');
  });
});

describe('cleanup', () => {
  it('removes sessions ended more than a day ago and keeps live ones', async () => {
    const user = await db.user.create({
      data: {
        id: uuidv7(),
        email: `cleanup-${uuidv7()}@example.test`,
        name: 'Cleanup',
        status: 'active',
      },
    });
    const old = new Date(Date.now() - 3 * 24 * 3600_000);
    const mk = (revokedAt: Date | null, expiresAt: Date) =>
      db.session.create({
        data: {
          idHash: Buffer.from(uuidv7().replace(/-/g, '').padEnd(64, '0'), 'hex'),
          userId: user.id,
          mfaPassed: true,
          csrfSecret: Buffer.alloc(32),
          createdAt: old,
          lastSeenAt: old,
          expiresAt,
          revokedAt,
        },
      });
    const gone = await mk(old, new Date(Date.now() + 3600_000));
    const live = await mk(null, new Date(Date.now() + 3600_000));
    await runCleanup(db);
    expect(await db.session.findUnique({ where: { idHash: gone.idHash } })).toBeNull();
    expect(await db.session.findUnique({ where: { idHash: live.idHash } })).not.toBeNull();
  });
});
