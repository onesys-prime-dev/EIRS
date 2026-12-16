import { createPrismaClient } from '@eirs/db';
import { loadWorkerConfig } from './config.js';
import { runJob } from './jobs/index.js';
import { logger } from './logger.js';
import { nextDailyPht, Scheduler } from './schedule.js';

const cfg = loadWorkerConfig();
const db = createPrismaClient({ role: 'app', database: cfg.database, connectionLimit: 3 });

// Times from system-design §9 (worker jobs).
const scheduler = new Scheduler(
  [
    {
      name: 'audit-anchor',
      next: (n) => nextDailyPht(0, 30, n),
      run: () => runJob('audit-anchor', db, cfg),
    },
    {
      name: 'audit-verify',
      next: (n) => nextDailyPht(1, 30, n),
      run: () => runJob('audit-verify', db, cfg),
    },
    {
      name: 'cleanup',
      next: (n) => new Date(Math.floor(n.getTime() / 3600_000) * 3600_000 + 3600_000),
      run: () => runJob('cleanup', db, cfg),
    },
    {
      name: 'license-check',
      next: (n) => nextDailyPht(2, 15, n),
      run: () => runJob('license-check', db, cfg),
    },
    {
      name: 'backup-check',
      next: (n) => new Date(Math.floor(n.getTime() / 3600_000) * 3600_000 + 3600_000),
      run: () => runJob('backup-check', db, cfg),
    },
    {
      name: 'webhook-deliver',
      next: (n) => new Date(n.getTime() + 10_000),
      run: () => runJob('webhook-deliver', db, cfg),
    },
  ],
  (job, e) => logger.error({ job, err: e instanceof Error ? e.message : String(e) }, 'job failed'),
);
scheduler.start();
logger.info('EIRS worker started');

async function shutdown(signal: string): Promise<void> {
  logger.info({ signal }, 'stopping');
  await scheduler.stop();
  await db.$disconnect();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
