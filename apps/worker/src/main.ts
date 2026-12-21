import { writeFile } from 'node:fs/promises';
import { createPrismaClient } from '@eirs/db';
import { loadWorkerConfig } from './config.js';
import { runJob } from './jobs/index.js';
import { logger } from './logger.js';
import { nextDailyPht, Scheduler } from './schedule.js';

const HEARTBEAT_FILE = process.env.HEARTBEAT_FILE ?? '/tmp/eirs-alive';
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
      name: 'system-audit',
      next: (n) => new Date(Math.floor(n.getTime() / 3600_000) * 3600_000 + 3600_000),
      run: () => runJob('system-audit', db, cfg),
    },
    {
      name: 'webhook-deliver',
      next: (n) => new Date(n.getTime() + 10_000),
      run: () => runJob('webhook-deliver', db, cfg),
    },
    {
      name: 'cert-check',
      next: (n) => nextDailyPht(3, 0, n),
      run: () => runJob('cert-check', db, cfg),
    },
    {
      name: 'key-age',
      next: (n) => nextDailyPht(3, 10, n),
      run: () => runJob('key-age', db, cfg),
    },
    {
      name: 'bir-send',
      next: (n) => new Date(n.getTime() + 10_000),
      run: () => runJob('bir-send', db, cfg),
    },
    {
      name: 'bir-result',
      next: (n) => new Date(n.getTime() + 15_000),
      run: () => runJob('bir-result', db, cfg),
    },
    {
      name: 'bir-health',
      next: (n) => new Date(n.getTime() + 60_000),
      run: () => runJob('bir-health', db, cfg),
    },
    {
      name: 'queue-age-alerts',
      next: (n) => new Date(n.getTime() + 15 * 60_000),
      run: () => runJob('queue-age-alerts', db, cfg),
    },
  ],
  (job, e) => logger.error({ job, err: e instanceof Error ? e.message : String(e) }, 'job failed'),
);
scheduler.start();
logger.info('EIRS worker started');
// At once after a start, so an update or a roll-back is on record with the right time.
runJob('system-audit', db, cfg).catch((e: unknown) =>
  logger.error({ job: 'system-audit', err: String(e) }, 'job failed'),
);

// The container's health check reads this file: it is fresh only while the process is running.
const heartbeat = () =>
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- a fixed path set by the container
  writeFile(HEARTBEAT_FILE, String(Date.now())).catch(() => undefined /* read-only: no check */);
void heartbeat();
setInterval(() => void heartbeat(), 30_000).unref();

async function shutdown(signal: string): Promise<void> {
  logger.info({ signal }, 'stopping');
  await scheduler.stop();
  await db.$disconnect();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
