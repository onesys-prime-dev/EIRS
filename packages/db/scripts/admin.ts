/**
 * Database administration for developer PCs and first set-up of a server.
 * Runs as the administrator (DB_ADMIN_USER), never as the app.
 *
 *   pnpm db:admin setup    create schemas and the eirs_migrator / eirs_app users
 *   pnpm db:admin grants   (re)apply eirs_app rights from sql/grants.sql to every schema
 *
 * Order on a new PC: setup → pnpm db:migrate → grants → pnpm db:seed.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import mariadb, { type Connection } from 'mariadb';
import { dbTarget, driverOptions, loadEnv, repoRoot, requireEnv } from '../src/env.js';

loadEnv();
const NAME_RE = /^[A-Za-z0-9_]{1,64}$/;

function ident(name: string): string {
  if (!NAME_RE.test(name)) throw new Error(`Unsafe database or user name: ${name}`);
  return `\`${name}\``;
}

const host = process.env.DB_USER_HOST ?? 'localhost';
const appUser = requireEnv('DB_USER');
const migratorUser = requireEnv('DB_MIGRATOR_USER');
// A server has one schema; a developer PC also has a test one and Prisma's shadow.
const production = process.env.NODE_ENV === 'production';
const schemas = [requireEnv('DB_NAME'), ...(production ? [] : [requireEnv('DB_TEST_NAME')])];
const shadow = production ? [] : [process.env.DB_SHADOW_NAME ?? 'eirs_shadow'];
/** Set where backups run; its rights are fixed below (data-model §11). */
const backupUser = process.env.DB_BACKUP_USER || null;
const account = (u: string) => `${ident(u)}@'${host.replace(/'/g, '')}'`;

async function connect() {
  const t = dbTarget('admin', 'mysql');
  return mariadb.createConnection({ ...driverOptions(t), multipleStatements: false });
}

async function setup(): Promise<void> {
  const conn = await connect();
  try {
    for (const db of [...schemas, ...shadow]) {
      await conn.query(
        `CREATE DATABASE IF NOT EXISTS ${ident(db)} CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`,
      );
    }
    for (const [user, pwVar] of [
      [migratorUser, 'DB_MIGRATOR_PASSWORD'],
      [appUser, 'DB_PASSWORD'],
      ...(backupUser ? ([[backupUser, 'DB_BACKUP_PASSWORD']] as const) : []),
    ] as const) {
      // Values are escaped by the driver; names are checked by ident().
      await conn.query(`CREATE USER IF NOT EXISTS ${account(user)} IDENTIFIED BY ?`, [
        requireEnv(pwVar),
      ]);
      await conn.query(`ALTER USER ${account(user)} IDENTIFIED BY ?`, [requireEnv(pwVar)]);
    }
    // The migrator owns the schema (DDL, triggers) but cannot grant (data-model §11).
    await conn.query(`REVOKE ALL PRIVILEGES, GRANT OPTION FROM ${account(migratorUser)}`);
    for (const db of [...schemas, ...shadow]) {
      await conn.query(`GRANT ALL PRIVILEGES ON ${ident(db)}.* TO ${account(migratorUser)}`);
    }
    // Triggers (SEC-DB-3) are created by the migrator, which has no SUPER. With row-based binary
    // logs (MySQL 8.4 default) this setting only removes the SUPER check; the deploy runbook sets
    // the same in my.cnf on servers.
    const [fmt] = await conn.query<{ f: string }[]>('SELECT @@binlog_format AS f');
    if (fmt?.f !== 'ROW') throw new Error('binlog_format must be ROW');
    await conn.query('SET PERSIST log_bin_trust_function_creators = ON');
    // Finding F2: the app user must not keep ALL PRIVILEGES from the old README.
    await conn.query(`REVOKE ALL PRIVILEGES, GRANT OPTION FROM ${account(appUser)}`);
    console.log(`Schemas ready: ${[...schemas, ...shadow].join(', ')}`);
    console.log(`Users ready: ${migratorUser} (schema owner), ${appUser} (no rights until grants)`);
  } finally {
    await conn.end();
  }
}

async function grants(): Promise<void> {
  // Fixed path inside the repository.
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  const sql = readFileSync(resolve(repoRoot, 'packages/db/sql/grants.sql'), 'utf8');
  const statements = sql
    .split('\n')
    .filter((l) => !l.trim().startsWith('--'))
    .join('\n')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
  const conn = await connect();
  try {
    await conn.query(`REVOKE ALL PRIVILEGES, GRANT OPTION FROM ${account(appUser)}`);
    for (const db of schemas) {
      for (const s of statements) {
        await conn.query(s.replaceAll('{{db}}', ident(db)).replaceAll('{{app}}', account(appUser)));
      }
    }
    console.log(`Applied ${statements.length} grants to ${appUser} on ${schemas.join(', ')}`);
    if (backupUser) await grantBackup(conn, account(backupUser));
  } finally {
    await conn.end();
  }
}

/** Read everything, copy the change logs, report a run: nothing else (SEC-DB-2). */
async function grantBackup(conn: Connection, user: string): Promise<void> {
  await conn.query(`REVOKE ALL PRIVILEGES, GRANT OPTION FROM ${user}`);
  // These four cannot be limited to one schema.
  await conn.query(
    `GRANT RELOAD, PROCESS, REPLICATION CLIENT, REPLICATION SLAVE ON *.* TO ${user}`,
  );
  for (const db of schemas) {
    await conn.query(
      `GRANT SELECT, SHOW VIEW, TRIGGER, LOCK TABLES, EVENT ON ${ident(db)}.* TO ${user}`,
    );
    await conn.query(`GRANT INSERT ON ${ident(db)}.backup_runs TO ${user}`);
  }
  console.log(`Applied the backup rights on ${schemas.join(', ')}`);
}

const cmd = process.argv[2];
const run = cmd === 'setup' ? setup : cmd === 'grants' ? grants : null;
if (!run) {
  console.error('Usage: admin.ts setup | grants');
  process.exit(2);
}
run().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
