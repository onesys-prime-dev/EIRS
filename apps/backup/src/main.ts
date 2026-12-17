/**
 * Commands (see docs/backup-and-restore.md):
 *
 *   keygen                                   make an officer's key pair (on an offline computer)
 *   full | binlog | files                    one backup, for cron
 *   schedule                                 keep running: what the backup container does
 *   restore <schema> <identity file> [--until <ISO time>] [--documents <folder>]
 *
 * Settings: BACKUP_DIR, BACKUP_RECIPIENT_FILE, DB_BACKUP_USER, DB_BACKUP_PASSWORD, DB_NAME,
 * DOCUMENT_DIR, MYSQL_BIN_DIR. Restore also needs DB_ADMIN_USER and DB_ADMIN_PASSWORD.
 */
/* eslint-disable security/detect-non-literal-fs-filename -- files named by the operator */
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { generateIdentity, identityToRecipient } from 'age-encryption';
import { dbTarget, loadEnv, repoRoot, requireEnv } from '@eirs/db';
import { binlogBackup, filesBackup, fullBackup, tick, type BackupConfig } from './backup.js';
import { restore } from './restore.js';

loadEnv();

const binDir = process.env.MYSQL_BIN_DIR || null;

/** One public key to a line; lines starting with # are notes. */
async function recipients(): Promise<string[]> {
  const list = (await readFile(requireEnv('BACKUP_RECIPIENT_FILE'), 'utf8'))
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  if (list.length === 0) throw new Error('BACKUP_RECIPIENT_FILE names no public key');
  return list;
}

async function config(): Promise<BackupConfig> {
  return {
    binDir,
    dir: requireEnv('BACKUP_DIR'),
    documentsDir: process.env.DOCUMENT_DIR ?? join(repoRoot, 'var', 'documents'),
    recipients: await recipients(),
    db: {
      host: process.env.DB_HOST ?? '127.0.0.1',
      port: Number(process.env.DB_PORT ?? 3306),
      database: requireEnv('DB_NAME'),
      user: requireEnv('DB_BACKUP_USER'),
      password: requireEnv('DB_BACKUP_PASSWORD'),
    },
  };
}

function option(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i < 0 ? undefined : args[i + 1];
}

async function run([command, ...args]: string[]): Promise<void> {
  switch (command) {
    case 'keygen': {
      const identity = await generateIdentity();
      console.log(`# public key: ${await identityToRecipient(identity)}\n${identity}`);
      return;
    }
    case 'full':
    case 'binlog':
    case 'files': {
      const job = { full: fullBackup, binlog: binlogBackup, files: filesBackup }[command];
      const r = await job(await config());
      console.log(JSON.stringify({ kind: command, ok: true, size: r.size, at: r.location }));
      return;
    }
    case 'schedule': {
      const cfg = await config();
      // The container's health check reads this file; a failed turn does not stop it being fresh,
      // because the failure is already in backup_runs and raised by the worker's check.
      const heartbeat = process.env.HEARTBEAT_FILE ?? '/tmp/eirs-alive';
      const beat = () => writeFile(heartbeat, String(Date.now())).catch(() => undefined);
      setInterval(() => void beat(), 30_000).unref();
      await beat();
      for (;;) {
        // A failed turn is recorded in backup_runs and tried again at the next one.
        try {
          console.log(JSON.stringify({ ran: await tick(cfg), at: new Date().toISOString() }));
        } catch (e) {
          console.error(JSON.stringify({ event: 'backup_failed', err: String(e) }));
        }
        await new Promise((r) => setTimeout(r, 300_000 - (Date.now() % 300_000)));
      }
    }
    case 'restore': {
      const [schema, identityFile] = args;
      if (!schema || !identityFile) {
        throw new Error('Usage: restore <schema> <identity file> [--until t] [--documents dir]');
      }
      const identity = (await readFile(identityFile, 'utf8'))
        .split('\n')
        .map((l) => l.trim())
        .find((l) => l.startsWith('AGE-SECRET-KEY-'));
      if (!identity) throw new Error('No age private key in that file');
      const until = option(args, '--until');
      if (until && Number.isNaN(Date.parse(until))) throw new Error('--until is not a time');
      const report = await restore({
        binDir,
        dir: requireEnv('BACKUP_DIR'),
        source: requireEnv('DB_NAME'),
        db: dbTarget('admin', schema),
        identity,
        until: until ? new Date(until) : undefined,
        documentsDir: option(args, '--documents'),
      });
      console.log(JSON.stringify(report, null, 2));
      if (report.problems.length > 0) process.exitCode = 1;
      return;
    }
    default:
      throw new Error('Commands: keygen, full, binlog, files, schedule, restore');
  }
}

run(process.argv.slice(2)).catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
