/**
 * The MySQL command-line tools. Arguments are passed as a list (no shell), and the password goes
 * in a private option file, never on the command line.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { driverOptions, type DbTarget } from '@eirs/db';

export interface Tools {
  /** Folder of the MySQL programs; null uses PATH. */
  binDir: string | null;
}

const quoted = (v: string) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/** A folder only this user can read, removed afterwards. */
export async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'eirs-backup-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function withOptionFile<T>(db: DbTarget, fn: (arg: string) => Promise<T>): Promise<T> {
  return withTempDir(async (dir) => {
    const lines = [
      '[client]',
      `host=${quoted(db.host)}`,
      `port=${db.port}`,
      `user=${quoted(db.user)}`,
      `password=${quoted(db.password)}`,
    ];
    // Anywhere but this machine, the connection must be TLS to a verified server (SEC-DB-1).
    if (driverOptions(db).ssl) {
      lines.push('ssl-mode=VERIFY_IDENTITY', `ssl-ca=${quoted(process.env.DB_SSL_CA!)}`);
    }
    // Not under [client]: mysqlbinlog refuses the setting.
    for (const tool of ['mysql', 'mysqldump']) {
      lines.push(`[${tool}]`, 'default-character-set=utf8mb4');
    }
    const file = join(dir, 'client.cnf');
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- our own temporary folder
    await writeFile(file, `${lines.join('\n')}\n`, { mode: 0o600 });
    return fn(`--defaults-extra-file=${file}`);
  });
}

export interface Running {
  stdin: Writable;
  stdout: Readable;
  /** Resolves on exit code 0; otherwise rejects with what the tool said. */
  done: Promise<void>;
}

export function start(tools: Tools, name: string, args: string[]): Running {
  const program = tools.binDir ? join(tools.binDir, name) : name;
  const child = spawn(program, args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    // mysqlbinlog reads --stop-datetime in local time: always give it UTC.
    env: { ...process.env, TZ: 'UTC' },
  });
  let said = '';
  child.stderr.on('data', (d: Buffer) => {
    said = (said + d.toString()).slice(-2000);
  });
  const done = new Promise<void>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0 ? resolve() : reject(new Error(`${name} failed: ${said.trim() || code}`)),
    );
  });
  // Awaited by the caller later; a failure meanwhile is not "unhandled".
  done.catch(() => undefined);
  return { stdin: child.stdin, stdout: child.stdout, done };
}
