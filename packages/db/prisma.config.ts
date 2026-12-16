import { defineConfig } from 'prisma/config';
import { dbTarget, loadEnv, mysqlUrl } from './src/env.js';

// Migrations run as eirs_migrator, never as the app user (SEC-DB-2).
// DB_TARGET=test points them at the test schema.
loadEnv();
const database = process.env.DB_TARGET === 'test' ? process.env.DB_TEST_NAME : process.env.DB_NAME;

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: {
    url: mysqlUrl(dbTarget('migrator', database)),
    shadowDatabaseUrl: mysqlUrl(dbTarget('migrator', process.env.DB_SHADOW_NAME ?? 'eirs_shadow')),
  },
});
