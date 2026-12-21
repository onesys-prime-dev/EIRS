/**
 * Restore (SEC-BK-4): the last full dump, then the change logs after it, into an empty schema,
 * then the documents. It finishes by checking the audit chains and the number series, so a
 * restore test proves the data is whole and not only that it loaded.
 */
/* eslint-disable security/detect-non-literal-fs-filename -- configured folders and our temporary ones */
import { createWriteStream } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import mariadb, { type Connection } from 'mariadb';
import { driverOptions, PLATFORM_KEY, verifyChain, type DbTarget, type RawDb } from '@eirs/db';
import { uuidv7 } from '@eirs/shared';
import { latestFull, root, type BinlogManifest, type FileManifest } from './backup.js';
import { start, withOptionFile, withTempDir, type Tools } from './mysql.js';
import { manifests, open } from './store.js';

export interface RestoreOptions extends Tools {
  dir: string;
  /** Schema that was backed up. */
  source: string;
  /** An administrator, and the empty schema to restore into. */
  db: DbTarget;
  /** An officer's age private key (AGE-SECRET-KEY-1...). */
  identity: string;
  /** Stop at this moment (to just before a mistake); everything by default. */
  until?: Date;
  documentsDir?: string;
}

export interface RestoreReport {
  fullFrom: string;
  changeLogs: number;
  documents: number;
  auditChains: number;
  problems: string[];
  seconds: number;
}

const NAME_RE = /^[A-Za-z0-9_]{1,64}$/;
const logNumber = (name: string) => Number(name.slice(name.lastIndexOf('.') + 1));

async function load(tools: Tools, args: string[], sql: Readable): Promise<void> {
  const mysql = start(tools, 'mysql', args);
  mysql.stdout.resume();
  await pipeline(sql, mysql.stdin).catch(async (e) => {
    // The client's own message says more than "broken pipe".
    await mysql.done;
    throw e;
  });
  await mysql.done;
}

export async function restore(o: RestoreOptions): Promise<RestoreReport> {
  const started = Date.now();
  const target = o.db.database;
  if (!NAME_RE.test(target) || !NAME_RE.test(o.source)) throw new Error('Unsafe schema name');
  const conn = await mariadb.createConnection(driverOptions(o.db));
  try {
    const [tables] = await conn.query<{ n: bigint }[]>(
      'SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = ?',
      [target],
    );
    if (Number(tables!.n) > 0) {
      throw new Error(`${target} is not empty: a restore only ever goes into an empty schema`);
    }
    const dir = root(o, o.source);
    const full = await latestFull(dir, o.until);
    if (!full) throw new Error('There is no full backup to restore from');

    const logFolder = join(dir, 'binlog', full.serverUuid);
    const logs = (await manifests<BinlogManifest>(logFolder))
      .map(([, m]) => m)
      .filter((m) => m.name >= full.binlogFile)
      .sort((a, b) => logNumber(a.name) - logNumber(b.name));
    logs.forEach((m, i) => {
      const expected = logNumber(full.binlogFile) + i;
      if (logNumber(m.name) !== expected) {
        throw new Error(`Change log ${expected} is missing: restore with --until before it`);
      }
    });

    await withOptionFile(o.db, async (options) => {
      const dumpFile = await open(join(dir, 'full'), full, o.identity);
      const gunzip = createGunzip();
      const unzipped = pipeline(dumpFile, gunzip);
      unzipped.catch(() => undefined);
      await load(o, [options, target], gunzip);
      await unzipped;

      if (logs.length === 0) return;
      await withTempDir(async (tmp) => {
        const files: string[] = [];
        for (const m of logs) {
          const path = join(tmp, m.name);
          await pipeline(await open(logFolder, m, o.identity), createWriteStream(path));
          files.push(path);
        }
        const replay = start(o, 'mysqlbinlog', [
          `--start-position=${full.binlogPosition}`,
          ...(o.until
            ? [`--stop-datetime=${o.until.toISOString().slice(0, 19).replace('T', ' ')}`]
            : []),
          `--rewrite-db=${o.source}->${target}`,
          `--database=${target}`,
          '--skip-gtids',
          ...files,
        ]);
        replay.stdin.end();
        // --binary-mode: the change logs carry raw bytes.
        await load(o, [options, '--binary-mode', target], replay.stdout);
        await replay.done;
      });
    });

    const documents = o.documentsDir
      ? await restoreFiles(join(dir, 'files'), o.documentsDir, o.identity)
      : 0;
    await conn.query(`USE \`${target}\``);
    const checked = await verify(conn);
    await noteRestore(conn, o.source, target, {
      id: uuidv7(),
      restoredInto: target,
      fullFrom: full.createdAt,
      until: o.until?.toISOString() ?? null,
      changeLogs: logs.length,
      documents,
      problems: checked.problems.length,
    });
    return {
      fullFrom: full.createdAt,
      changeLogs: logs.length,
      documents,
      ...checked,
      seconds: Math.round((Date.now() - started) / 1000),
    };
  } finally {
    await conn.end();
  }
}

/** The newest copy of each document. Nothing that is already there is written over. */
async function restoreFiles(folder: string, to: string, identity: string): Promise<number> {
  const newest = new Map<string, [string, FileManifest]>();
  for (const [dir, m] of await manifests<FileManifest>(folder)) {
    const seen = newest.get(m.path);
    if (!seen || seen[1].createdAt < m.createdAt) newest.set(m.path, [dir, m]);
  }
  const base = resolve(to);
  for (const [dir, m] of newest.values()) {
    const path = resolve(base, m.path);
    if (!path.startsWith(base + sep)) throw new Error(`Unsafe document path: ${m.path}`);
    await mkdir(dirname(path), { recursive: true });
    await pipeline(await open(dir, m, identity), createWriteStream(path, { flags: 'wx' }));
  }
  return newest.size;
}

/**
 * Leaves a note of the restore for the worker to put in the audit trail, in two places: the
 * restored database (its trail cannot be written yet, as its triggers need the grants applied
 * afterwards), and the database that was backed up, if it is still there, so that a practice
 * restore is on record in the running system.
 */
async function noteRestore(
  conn: Connection,
  source: string,
  target: string,
  what: { id: string } & Record<string, unknown>,
): Promise<void> {
  const insert = (schema: string) =>
    conn.query(
      `INSERT INTO \`${schema}\`.system_settings (\`key\`, value, updated_at)
       VALUES (?, ?, UTC_TIMESTAMP(3))`,
      [`restore.${what.id}`, JSON.stringify(what)],
    );
  await insert(target);
  // On a new server after a disaster there is no database that was backed up: that is fine.
  if (source !== target) await insert(source).catch(() => undefined);
}

async function verify(conn: Connection): Promise<{ auditChains: number; problems: string[] }> {
  const raw = {
    $queryRaw: <T>(sql: TemplateStringsArray, ...values: unknown[]) =>
      conn.query<T>(sql.join('?'), values),
    $executeRaw: () => Promise.reject(new Error('A check never writes')),
  } satisfies RawDb;
  const problems: string[] = [];
  const heads = await conn.query<{ company_key: string }[]>(
    'SELECT company_key FROM audit_chain_heads',
  );
  for (const { company_key } of heads) {
    const r = await verifyChain(raw, company_key === PLATFORM_KEY ? null : company_key);
    if (!r.ok)
      problems.push(`Audit chain ${company_key}: ${r.reason ?? 'broken'} at ${r.brokenAt}`);
  }
  // Every number a series has handed out belongs to a document.
  for (const table of ['invoices', 'memos']) {
    const type = table === 'invoices' ? 'INVOICE' : 'CREDIT_MEMO';
    const gaps = await conn.query<{ id: string }[]>(
      `SELECT s.id FROM document_series s
        WHERE s.doc_type = ?
          AND s.next_number - s.start_number >
              (SELECT COUNT(DISTINCT d.serial_number) FROM ${table} d
                WHERE d.company_id = s.company_id AND d.branch_id = s.branch_id
                  AND d.doc_type = s.doc_type
                  AND d.serial_number >= s.start_number AND d.serial_number < s.next_number)`,
      [type],
    );
    for (const s of gaps) problems.push(`Number series ${s.id}: a number has no document`);
  }
  return { auditChains: heads.length, problems };
}
