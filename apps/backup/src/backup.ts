/**
 * The three backups (SEC-BK-1): a full dump each day, the binary logs every 5 minutes (so no more
 * than a few minutes of work can be lost), and the stored documents. Runs as its own database
 * user, which can read the data and add backup reports and nothing else.
 */
/* eslint-disable security/detect-non-literal-fs-filename -- configured folders and our temporary ones */
import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { PassThrough } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import mariadb from 'mariadb';
import { driverOptions, type DbTarget } from '@eirs/db';
import { uuidv7 } from '@eirs/shared';
import { start, withOptionFile, withTempDir, type Tools } from './mysql.js';
import { manifests, seal, sha256File, stamp, writeManifest, type Manifest } from './store.js';

export interface BackupConfig extends Tools {
  /** The mounted backup storage. */
  dir: string;
  documentsDir: string;
  /** age public keys; the private keys are offline with two officers. */
  recipients: string[];
  /** The backup database user, and the schema to back up. */
  db: DbTarget;
}

export interface FullManifest extends Manifest {
  database: string;
  serverUuid: string;
  /** Where the change logs that follow this dump begin. */
  binlogFile: string;
  binlogPosition: number;
}

export interface BinlogManifest extends Manifest {
  name: string;
}

export interface FileManifest extends Manifest {
  path: string;
}

export const root = (cfg: { dir: string }, database: string) => join(cfg.dir, database);

type Kind = 'full' | 'binlog' | 'files';

async function query<T>(db: DbTarget, sql: string, values: unknown[] = []): Promise<T> {
  const conn = await mariadb.createConnection(driverOptions(db));
  try {
    return await conn.query<T>(sql, values);
  } finally {
    await conn.end();
  }
}

/** Runs a backup and records it in backup_runs, whether it succeeds or not (item 16). */
async function recorded<T extends { size: number; sha256?: string; location: string }>(
  cfg: BackupConfig,
  kind: Kind,
  run: () => Promise<T>,
): Promise<T> {
  const startedAt = new Date();
  const add = (status: 'ok' | 'failed', r?: T, error?: string) =>
    query(
      cfg.db,
      `INSERT INTO backup_runs
         (id, kind, started_at, finished_at, size_bytes, sha256, location, status, error)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        uuidv7(),
        kind,
        startedAt,
        new Date(),
        r?.size ?? null,
        r?.sha256 ? Buffer.from(r.sha256, 'hex') : null,
        r?.location.slice(0, 500) ?? null,
        status,
        error?.slice(0, 1000) ?? null,
      ],
    );
  try {
    const result = await run();
    await add('ok', result);
    return result;
  } catch (e) {
    await add('failed', undefined, e instanceof Error ? e.message : String(e)).catch(
      () => undefined,
    );
    throw e;
  }
}

const serverUuid = async (db: DbTarget) =>
  (await query<{ u: string }[]>(db, 'SELECT @@server_uuid AS u'))[0]!.u;

/** Passes a dump through, noting the binary log position written near its start. */
function positionOf(): { through: PassThrough; found: () => { file: string; position: number } } {
  let head = '';
  const through = new PassThrough();
  through.on('data', (chunk: Buffer) => {
    if (head.length < 65_536) head += chunk.toString('latin1');
  });
  return {
    through,
    found: () => {
      const m = /SOURCE_LOG_FILE='([^']+)', SOURCE_LOG_POS=(\d+)/.exec(head);
      if (!m) throw new Error('The dump has no binary log position');
      return { file: m[1]!, position: Number(m[2]) };
    },
  };
}

export function fullBackup(cfg: BackupConfig) {
  return recorded(cfg, 'full', () =>
    withOptionFile(cfg.db, async (options) => {
      const folder = join(root(cfg, cfg.db.database), 'full');
      const createdAt = new Date();
      const file = `${stamp(createdAt)}.sql.gz.age`;
      const dump = start(cfg, 'mysqldump', [
        options,
        '--single-transaction',
        '--source-data=2',
        '--triggers',
        '--hex-blob',
        '--no-tablespaces',
        '--set-gtid-purged=OFF',
        cfg.db.database,
      ]);
      const position = positionOf();
      const gzip = createGzip();
      const compressed = pipeline(dump.stdout, position.through, gzip);
      compressed.catch(() => undefined);
      const written = await seal(gzip, cfg.recipients, join(folder, file));
      // A dump that stopped half way still makes a readable file: without a manifest it is unused.
      await dump.done;
      await compressed;
      const at = position.found();
      const manifest: FullManifest = {
        file,
        ...written,
        createdAt: createdAt.toISOString(),
        database: cfg.db.database,
        serverUuid: await serverUuid(cfg.db),
        binlogFile: at.file,
        binlogPosition: at.position,
      };
      await writeManifest(join(folder, `${stamp(createdAt)}.json`), manifest);
      return { ...written, location: join(folder, file), manifest };
    }),
  );
}

const DAY_MS = 86_400_000;

/**
 * One turn of the scheduler, run every 5 minutes: a full dump and the documents when the last
 * dump is a day old (or there is none), then the change logs.
 */
export async function tick(cfg: BackupConfig, now = new Date()): Promise<Kind[]> {
  const full = await latestFull(root(cfg, cfg.db.database));
  const ran: Kind[] = [];
  if (!full || now.getTime() - Date.parse(full.createdAt) >= DAY_MS) {
    await fullBackup(cfg);
    await filesBackup(cfg);
    ran.push('full', 'files');
  }
  await binlogBackup(cfg);
  ran.push('binlog');
  return ran;
}

export async function latestFull(dir: string, before?: Date): Promise<FullManifest | null> {
  const all = (await manifests<FullManifest>(join(dir, 'full'))).map(([, m]) => m);
  const usable = all.filter((m) => !before || new Date(m.createdAt) <= before);
  return usable.sort((a, b) => a.createdAt.localeCompare(b.createdAt)).at(-1) ?? null;
}

/** Closes the current binary log and copies every closed one the storage does not have yet. */
export function binlogBackup(cfg: BackupConfig) {
  return recorded(cfg, 'binlog', async () => {
    const full = await latestFull(root(cfg, cfg.db.database));
    if (!full) throw new Error('Take a full backup first: change logs build on one');
    await query(cfg.db, 'FLUSH BINARY LOGS');
    const logs = await query<{ Log_name: string }[]>(cfg.db, 'SHOW BINARY LOGS');
    const uuid = await serverUuid(cfg.db);
    const folder = join(root(cfg, cfg.db.database), 'binlog', uuid);
    const have = new Set((await manifests<BinlogManifest>(folder)).map(([, m]) => m.name));
    // Logs from before the last dump are of no use; the newest one is still being written.
    const from = full.serverUuid === uuid ? full.binlogFile : '';
    const wanted = logs
      .slice(0, -1)
      .map((l) => l.Log_name)
      .filter((name) => name >= from && !have.has(name));

    let size = 0;
    await withOptionFile(cfg.db, async (options) => {
      for (const name of wanted) {
        await withTempDir(async (tmp) => {
          const copy = start(cfg, 'mysqlbinlog', [
            options,
            '--read-from-remote-server',
            '--raw',
            `--result-file=${tmp}${sep}`,
            name,
          ]);
          copy.stdin.end();
          copy.stdout.resume();
          await copy.done;
          const file = `${name}.${stamp()}.age`;
          const written = await seal(
            createReadStream(join(tmp, name)),
            cfg.recipients,
            join(folder, file),
          );
          await writeManifest<BinlogManifest>(join(folder, `${name}.json`), {
            file,
            ...written,
            createdAt: new Date().toISOString(),
            name,
          });
          size += written.size;
        });
      }
    });
    return { size, location: folder, copied: wanted };
  });
}

async function* walk(dir: string): AsyncGenerator<string> {
  const entries = await readdir(dir, { withFileTypes: true }).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return [];
    throw e;
  });
  for (const e of entries) {
    // Exports are temporary copies of what the database and documents already hold.
    if (e.isDirectory()) {
      if (e.name !== 'exports') yield* walk(join(dir, e.name));
    } else if (e.isFile()) yield join(dir, e.name);
  }
}

/** Copies each stored document that is new or has changed. */
export function filesBackup(cfg: BackupConfig) {
  return recorded(cfg, 'files', async () => {
    const folder = join(root(cfg, cfg.db.database), 'files');
    let size = 0;
    let copied = 0;
    for await (const path of walk(cfg.documentsDir)) {
      const rel = relative(cfg.documentsDir, path).split(sep).join('/');
      const content = (await sha256File(path)).slice(0, 16);
      const marker = join(folder, `${rel}.${content}.json`);
      if (await stat(marker).catch(() => null)) continue;
      const file = `${rel.split('/').at(-1)!}.${content}.${stamp()}.age`;
      const written = await seal(createReadStream(path), cfg.recipients, join(marker, '..', file));
      await writeManifest<FileManifest>(marker, {
        file,
        ...written,
        createdAt: new Date().toISOString(),
        path: rel,
      });
      size += written.size;
      copied++;
    }
    return { size, location: folder, copied };
  });
}
