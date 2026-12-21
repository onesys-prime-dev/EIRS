import { auditBackupRuns, auditRestore, auditSoftwareVersion, type PrismaClient } from '@eirs/db';
import { BirContext } from '../bir/context.js';
import { runHealth, runQueueAgeAlerts } from '../bir/health.js';
import { runResults } from '../bir/results.js';
import { runSend } from '../bir/sender.js';
import type { WorkerConfig } from '../config.js';
import { logger } from '../logger.js';
import { runAuditAnchor } from './audit-anchor.js';
import { runAuditVerify, type ChainProblem } from './audit-verify.js';
import { resolveAlerts } from '../bir/alerts.js';
import { raiseBackupAlerts, runBackupCheck } from './backup-check.js';
import { runCertCheck } from './cert-check.js';
import { runKeyAge } from './key-age.js';
import { runCleanup } from './cleanup.js';
import { runFieldKeyRotate } from './field-key-rotate.js';
import { runLicenseCheck } from './license-check.js';
import { runWebhookDeliver } from './webhook-deliver.js';

/** Every job: the worker schedules them, and each can be run by hand (run-once.ts). */
export const JOB_NAMES = [
  'audit-anchor',
  'audit-verify',
  'cleanup',
  'webhook-deliver',
  'field-key-rotate',
  'license-check',
  'backup-check',
  'system-audit',
  'cert-check',
  'key-age',
  'bir-send',
  'bir-result',
  'bir-health',
  'queue-age-alerts',
] as const;
export type JobName = (typeof JOB_NAMES)[number];

/** One context per process, so BIR logins are reused between runs. */
const contexts = new WeakMap<WorkerConfig, BirContext>();
function birContext(db: PrismaClient, cfg: WorkerConfig): BirContext {
  let c = contexts.get(cfg);
  if (!c) {
    c = new BirContext(db, cfg.fieldKeys, { settings: cfg.bir });
    contexts.set(cfg, c);
  }
  return c;
}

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
    case 'system-audit': {
      // Restores, version changes and backup runs, into the audit trail (module 11).
      const restored = await auditRestore(db);
      const version = await auditSoftwareVersion(db, {
        version: cfg.version,
        release: cfg.release ?? 'dev',
      });
      const backups = await auditBackupRuns(db);
      if (restored > 0 || version || backups > 0) {
        logger.info(
          { job: name, restored, version, backups, ms: Date.now() - started },
          'job done',
        );
      }
      return;
    }
    case 'backup-check': {
      if (!cfg.backupCheck) return;
      const problems = await runBackupCheck(db);
      if (problems.length === 0) {
        await resolveAlerts(db, null, 'backup_problem', new Date());
        return;
      }
      // The on-call person is alerted from this log event (security-baseline §7).
      logger.error({ job: name, event: 'backup_problem', problems }, 'backups need attention');
      await raiseBackupAlerts(db, problems);
      throw new Error(`${problems.length} backup(s) late or failed`);
    }
    case 'cert-check': {
      if (cfg.certFiles.length === 0) return;
      const r = await runCertCheck(db, cfg.certFiles);
      logger.info(
        { job: name, certificates: r.map((x) => [x.name, x.state, x.daysLeft]) },
        'job done',
      );
      return;
    }
    case 'key-age': {
      const r = await runKeyAge(db, cfg.fieldKeys);
      logger.info({ job: name, ...r }, 'job done');
      return;
    }
    case 'bir-send': {
      const r = await runSend(birContext(db, cfg));
      if (r.claimed + r.held > 0)
        logger.info({ job: name, ...r, ms: Date.now() - started }, 'job done');
      return;
    }
    case 'bir-result': {
      const r = await runResults(birContext(db, cfg));
      if (r.asked > 0) logger.info({ job: name, ...r, ms: Date.now() - started }, 'job done');
      return;
    }
    case 'bir-health': {
      const r = await runHealth(birContext(db, cfg));
      if (r.degraded + r.offline > 0) logger.warn({ job: name, ...r }, 'BIR is not fully online');
      return;
    }
    case 'queue-age-alerts': {
      await runQueueAgeAlerts(birContext(db, cfg));
      return;
    }
    case 'cleanup': {
      const r = await runCleanup(db);
      logger.info({ job: name, ...r, ms: Date.now() - started }, 'job done');
      return;
    }
  }
}
