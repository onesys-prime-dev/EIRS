import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

/** Repository root (packages/db/src → ../../..). */
export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

let loaded = false;

/** Loads the repository's .env once (developer PCs). Servers set real environment variables. */
export function loadEnv(): void {
  if (loaded) return;
  loaded = true;
  const file = resolve(repoRoot, '.env');
  if (existsSync(file)) process.loadEnvFile(file);
}

export function requireEnv(name: string): string {
  const v = process.env[name];
  if (v === undefined || v === '') throw new Error(`${name} is not set`);
  return v;
}

export interface DbTarget {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
}

export type DbRole = 'app' | 'migrator' | 'admin';

/** The schema a program works on: DB_TEST_NAME when DB_TARGET=test, else DB_NAME. */
export function databaseName(): string {
  return requireEnv(process.env.DB_TARGET === 'test' ? 'DB_TEST_NAME' : 'DB_NAME');
}

/** Connection settings for a database user. `database` defaults to databaseName(). */
export function dbTarget(role: DbRole, database?: string): DbTarget {
  loadEnv();
  const userVar = { app: 'DB_USER', migrator: 'DB_MIGRATOR_USER', admin: 'DB_ADMIN_USER' }[role];
  const pwVar = {
    app: 'DB_PASSWORD',
    migrator: 'DB_MIGRATOR_PASSWORD',
    admin: 'DB_ADMIN_PASSWORD',
  }[role];
  return {
    host: process.env.DB_HOST ?? '127.0.0.1',
    port: Number(process.env.DB_PORT ?? 3306),
    database: database ?? databaseName(),
    user: requireEnv(userVar),
    password: role === 'admin' ? (process.env[pwVar] ?? '') : requireEnv(pwVar),
  };
}

export function mysqlUrl(t: DbTarget): string {
  const u = encodeURIComponent(t.user);
  const p = encodeURIComponent(t.password);
  return `mysql://${u}:${p}@${t.host}:${t.port}/${encodeURIComponent(t.database)}`;
}

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

/**
 * Driver options for a target (SEC-DB-1). On loopback the server's RSA key may be fetched for
 * caching_sha2_password; any other host must use TLS verified against DB_SSL_CA.
 */
export function driverOptions(t: DbTarget): {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  timezone: string;
  allowPublicKeyRetrieval?: boolean;
  ssl?: { ca: string };
} {
  const base = { ...t, timezone: 'Z' };
  if (LOOPBACK.has(t.host)) return { ...base, allowPublicKeyRetrieval: true };
  const caFile = requireEnv('DB_SSL_CA');
  // Path comes from server configuration, never from a request.
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  return { ...base, ssl: { ca: readFileSync(caFile, 'utf8') } };
}
