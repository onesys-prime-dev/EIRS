/** Runs one job now: `pnpm --filter @eirs/worker job audit-verify`. Exit code 1 on failure. */
import { createPrismaClient } from '@eirs/db';
import { loadWorkerConfig } from './config.js';
import { runJob, type JobName } from './jobs/index.js';
import { logger } from './logger.js';

const NAMES: JobName[] = [
  'audit-anchor',
  'audit-verify',
  'cleanup',
  'webhook-deliver',
  'field-key-rotate',
  'license-check',
  'backup-check',
  'system-audit',
];
const name = process.argv[2] as JobName | undefined;
if (!name || !NAMES.includes(name)) {
  console.error(`Usage: job <${NAMES.join(' | ')}>`);
  process.exit(2);
}
const cfg = loadWorkerConfig();
const db = createPrismaClient({ role: 'app', database: cfg.database, connectionLimit: 2 });
try {
  await runJob(name, db, cfg);
} catch (e) {
  logger.error({ job: name, err: e instanceof Error ? e.message : String(e) }, 'job failed');
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
