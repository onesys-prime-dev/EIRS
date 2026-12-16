import type { PrismaClient } from '@eirs/db';
import type { WorkerConfig } from '../config.js';
import { logger } from '../logger.js';
import { runAuditAnchor } from './audit-anchor.js';
import { runAuditVerify, type ChainProblem } from './audit-verify.js';
import { runCleanup } from './cleanup.js';
import { runFieldKeyRotate } from './field-key-rotate.js';
import { runLicenseCheck } from './license-check.js';
import { runWebhookDeliver } from './webhook-deliver.js';

export type JobName =
  | 'audit-anchor'
  | 'audit-verify'
  | 'cleanup'
  | 'webhook-deliver'
  | 'field-key-rotate'
  | 'license-check';

/** SEV-1 (security-baseline §7): the on-call person is paged from this log event. */
function chainBroken(job: JobName, problems: ChainProblem[]): never {
  logger.fatal(
    { job, event: 'audit_chain_broken', severity: 'SEV-1', problems },
    'audit chain check failed',
  );
  throw new Error(`Audit chain check failed for ${problems.length} chain(s)`);
}

/** Runs one job and logs its result. Throws if the job finds a problem (exit code for cron). */
export async function runJob(name: JobName, db: PrismaClient, cfg: WorkerConfig): Promise<void> {
  const started = Date.now();
  switch (name) {
    case 'audit-anchor': {
      const r = await runAuditAnchor(db, cfg);
      logger.info(
        { job: name, anchors: r.anchors.length, file: r.file, ms: Date.now() - started },
        'job done',
      );
      if (r.problems.length > 0) chainBroken(name, r.problems);
      return;
    }
    case 'audit-verify': {
      const r = await runAuditVerify(db, cfg);
      if (r.problems.length > 0) chainBroken(name, r.problems);
      logger.info({ job: name, chains: r.checked, ms: Date.now() - started }, 'job done');
      return;
    }
    case 'webhook-deliver': {
      const r = await runWebhookDeliver(db, cfg);
      // Runs every few seconds: say something only when something was sent.
      if (r.delivered + r.retrying + r.failed > 0) {
        logger.info({ job: name, ...r, ms: Date.now() - started }, 'job done');
      }
      return;
    }
    case 'field-key-rotate': {
      const r = await runFieldKeyRotate(db, cfg.fieldKeys);
      logger.info({ job: name, ...r, ms: Date.now() - started }, 'job done');
      return;
    }
    case 'license-check': {
      if (!cfg.license) return;
      const r = await runLicenseCheck(db, { ...cfg.license, version: cfg.version });
      logger.info({ job: name, ...r, ms: Date.now() - started }, 'job done');
      return;
    }
    case 'cleanup': {
      const r = await runCleanup(db);
      logger.info({ job: name, ...r, ms: Date.now() - started }, 'job done');
      return;
    }
  }
}
