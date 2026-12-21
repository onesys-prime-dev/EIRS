/**
 * Backup and restore against the local MySQL (SEC-BK-1, BK-2, BK-4): a full dump of DB_TEST_NAME,
 * a change made after it, the change logs, then a restore into a schema made for this test.
 */
/* eslint-disable security/detect-non-literal-fs-filename -- this test's temporary folders */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { generateIdentity, identityToRecipient } from 'age-encryption';
import mariadb, { type Connection } from 'mariadb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appendAudit, createPrismaClient, dbTarget, driverOptions, loadEnv } from '@eirs/db';
import { uuidv7 } from '@eirs/shared';
import { binlogBackup, filesBackup, fullBackup, root, tick, type BackupConfig } from './backup.js';
import { restore, type RestoreOptions } from './restore.js';
import { manifests } from './store.js';

loadEnv();
const source = process.env.DB_TEST_NAME!;
const target = 'eirs_restore_test';
const binDir = process.env.MYSQL_BIN_DIR || null;

let dir: string;
let documents: string;
let cfg: BackupConfig;
let identity: string;
let admin: Connection;
let db: ReturnType<typeof createPrismaClient>;

/** A platform audit record, which this test can find again after the restore. */
const mark = async () => {
  const id = uuidv7();
  await db.$transaction((tx) =>
    appendAudit(tx, {
      companyId: null,
      actorType: 'system',
      actorName: 'Backup test',
      module: 'system',
      action: 'backup.test',
      entityType: 'test',
      entityId: id,
    }),
  );
  return id;
};
const restored = async (id: string) =>
  (await admin.query<unknown[]>(`SELECT 1 FROM ${target}.audit_logs WHERE entity_id = ?`, [id]))
    .length === 1;

const dropTarget = () => admin.query(`DROP DATABASE IF EXISTS ${target}`);
const freshTarget = async () => {
  await dropTarget();
  await admin.query(`CREATE DATABASE ${target}`);
};
const options = (over: Partial<RestoreOptions> = {}): RestoreOptions => ({
  binDir,
  dir: cfg.dir,
  source,
  db: dbTarget('admin', target),
  identity,
  ...over,
});

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'eirs-bk-'));
  documents = join(dir, 'documents');
  await mkdir(join(documents, 'invoices'), { recursive: true });
  await mkdir(join(documents, 'exports'), { recursive: true });
  await writeFile(join(documents, 'invoices', 'a.pdf'), 'first document');
  await writeFile(join(documents, 'exports', 'temp.bin'), 'not backed up');
  identity = await generateIdentity();
  cfg = {
    binDir,
    dir: join(dir, 'storage'),
    documentsDir: documents,
    recipients: [await identityToRecipient(identity)],
    db: {
      ...dbTarget('app', source),
      user: process.env.DB_BACKUP_USER!,
      password: process.env.DB_BACKUP_PASSWORD!,
    },
  };
  admin = await mariadb.createConnection(driverOptions(dbTarget('admin', 'mysql')));
  db = createPrismaClient({ role: 'app', database: source, connectionLimit: 2 });
}, 60_000);

afterAll(async () => {
  await dropTarget();
  // The restores above left their notes in the test database.
  await admin.query(`DELETE FROM ${source}.system_settings WHERE \`key\` LIKE 'restore.%'`);
  await admin.end();
  await db.$disconnect();
  await rm(dir, { recursive: true, force: true });
});

/** The one full backup this test made. */
const fullFile = async () => {
  const [first] = await manifests(join(root(cfg, source), 'full'));
  return join(first![0], first![1].file);
};

describe('backup and restore', () => {
  let before: string;
  let after: string;
  let fullAt: Date;

  it('takes a full dump, the change logs after it and the documents', async () => {
    await expect(binlogBackup(cfg)).rejects.toThrow('full backup first');
    before = await mark();
    const full = await fullBackup(cfg);
    fullAt = new Date(full.manifest.createdAt);
    // Made after the dump: only the change logs have it.
    await new Promise((r) => setTimeout(r, 1500));
    after = await mark();
    const logs = await binlogBackup(cfg);
    expect(logs.copied.length).toBeGreaterThan(0);
    expect((await filesBackup(cfg)).copied).toBe(1);
    expect((await filesBackup(cfg)).copied).toBe(0);
  }, 120_000);

  it('on its schedule copies the change logs, and takes a new dump after a day', async () => {
    expect(await tick(cfg)).toEqual(['binlog']);
    const spare = { ...cfg, dir: join(dir, 'scheduled') };
    expect(await tick(spare)).toEqual(['full', 'files', 'binlog']);
    const tomorrow = new Date(Date.now() + 86_400_000);
    expect(await tick(spare, tomorrow)).toEqual(['full', 'files', 'binlog']);
  }, 180_000);

  it('stores nothing readable', async () => {
    const bytes = await readFile(await fullFile());
    expect(bytes.subarray(0, 21).toString()).toBe('age-encryption.org/v1');
    expect(bytes.includes(Buffer.from('CREATE TABLE'))).toBe(false);
  });

  it('records each run where the app can read it but not write it', async () => {
    const all = await db.backupRun.findMany({ orderBy: { startedAt: 'asc' } });
    const runs = all.filter((r) => r.location?.startsWith(cfg.dir + sep));
    expect(runs.map((r) => `${r.kind}:${r.status}`)).toEqual([
      'full:ok',
      'binlog:ok',
      'files:ok',
      'files:ok',
      'binlog:ok',
    ]);
    await expect(
      db.backupRun.create({
        data: { id: uuidv7(), kind: 'full', startedAt: new Date(), status: 'ok' },
      }),
    ).rejects.toThrow();
  });

  it('restores the dump, replays the changes, and finds the data whole', async () => {
    await freshTarget();
    const out = join(dir, 'restored');
    const report = await restore(options({ documentsDir: out }));
    expect(await restored(before)).toBe(true);
    expect(await restored(after)).toBe(true);
    expect(report.changeLogs).toBeGreaterThan(0);
    expect(report.auditChains).toBeGreaterThan(0);
    expect(report.documents).toBe(1);
    expect(await readFile(join(out, 'invoices', 'a.pdf'), 'utf8')).toBe('first document');
    // Both say there was a restore, for the worker to put in the trail: the restored data, and the
    // database that was backed up, so that a practice restore is on record too.
    for (const schema of [target, source]) {
      const notes = await admin.query<{ value: string }[]>(
        `SELECT value FROM ${schema}.system_settings WHERE \`key\` LIKE 'restore.%'`,
      );
      const mine = notes
        .map((n) => JSON.parse(n.value) as { restoredInto: string; fullFrom: string })
        .filter((n) => n.fullFrom === report.fullFrom);
      expect(mine, schema).toEqual([
        expect.objectContaining({ restoredInto: target, documents: 1 }),
      ]);
    }
    // The triggers came with it: the restored audit trail is still append-only.
    await expect(
      admin.query(`DELETE FROM ${target}.audit_logs WHERE entity_id = ?`, [before]),
    ).rejects.toThrow();
  }, 180_000);

  it('can stop just before a moment, and never writes into a schema that has tables', async () => {
    await expect(restore(options())).rejects.toThrow('not empty');
    await freshTarget();
    await restore(options({ until: new Date(fullAt.getTime() + 1000) }));
    expect(await restored(before)).toBe(true);
    expect(await restored(after)).toBe(false);
  }, 180_000);

  it('cannot be read with another key, and notices a changed file', async () => {
    await freshTarget();
    await expect(restore(options({ identity: await generateIdentity() }))).rejects.toThrow();

    const path = await fullFile();
    const bytes = await readFile(path);
    bytes[bytes.length - 1]! ^= 1;
    await writeFile(path, bytes);
    await expect(restore(options())).rejects.toThrow('Checksum');
  });
});
