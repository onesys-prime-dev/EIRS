import { defineConfig } from 'prisma/config';
import { dbTarget, driverOptions, loadEnv, mysqlUrl, type DbTarget } from './src/env.js';

// Migrations run as eirs_migrator, never as the app user (SEC-DB-2).
// DB_TARGET=test points them at the test schema.
loadEnv();
const database = process.env.DB_TARGET === 'test' ? process.env.DB_TEST_NAME : process.env.DB_NAME;

/** Away from this machine the migration connection checks the server's certificate too. */
function url(t: DbTarget): string {
  if (!driverOptions(t).ssl) return mysqlUrl(t);
  return `${mysqlUrl(t)}?sslaccept=strict&sslcert=${encodeURIComponent(process.env.DB_SSL_CA!)}`;
}

// `prisma generate` runs on install and needs no database: a fresh checkout or a CI job has no
// settings. Every command that does need one has them.
const configured = Boolean(process.env.DB_MIGRATOR_USER || process.env.DB_NAME);

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  ...(configured && {
    datasource: {
      url: url(dbTarget('migrator', database)),
      shadowDatabaseUrl: url(dbTarget('migrator', process.env.DB_SHADOW_NAME ?? 'eirs_shadow')),
    },
  }),
});
