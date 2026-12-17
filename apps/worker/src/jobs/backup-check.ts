/**
 * backup-check (hourly): reads the backup reports and says which backups are late or failing
 * (SEC-BK-1, item 16). The limits match the recovery point: change logs no older than 15 minutes,
 * a full dump and a documents copy at least once a day.
 */
import type { BackupKind, PrismaClient } from '@eirs/db';
import { raiseAlert } from '../bir/alerts.js';

const MINUTE = 60_000;
export const BACKUP_LIMITS = {
  binlog: 15 * MINUTE,
  full: 26 * 60 * MINUTE,
  files: 26 * 60 * MINUTE,
} satisfies Partial<Record<BackupKind, number>>;

export interface BackupProblem {
  kind: keyof typeof BACKUP_LIMITS;
  reason: 'never' | 'late' | 'failed';
  lastOkAt: Date | null;
}

export async function runBackupCheck(db: PrismaClient, now = new Date()): Promise<BackupProblem[]> {
  const problems: BackupProblem[] = [];
  for (const kind of Object.keys(BACKUP_LIMITS) as BackupProblem['kind'][]) {
    const latest = await db.backupRun.findFirst({
      where: { kind },
      orderBy: { startedAt: 'desc' },
    });
    const ok = await db.backupRun.findFirst({
      where: { kind, status: 'ok' },
      orderBy: { startedAt: 'desc' },
    });
    const lastOkAt = ok?.startedAt ?? null;
    if (latest?.status === 'failed') problems.push({ kind, reason: 'failed', lastOkAt });
    else if (!lastOkAt) problems.push({ kind, reason: 'never', lastOkAt });
    else if (now.getTime() - lastOkAt.getTime() > BACKUP_LIMITS[kind]) {
      problems.push({ kind, reason: 'late', lastOkAt });
    }
  }
  return problems;
}

/** One alert per kind and last good time, so a backup that stays late is one alert, not one an hour. */
export async function raiseBackupAlerts(
  db: PrismaClient,
  problems: BackupProblem[],
  now = new Date(),
): Promise<void> {
  for (const p of problems) {
    await raiseAlert(db, {
      companyId: null,
      type: 'backup_problem',
      severity: 'SEV2',
      message: `Backup problem (${p.kind}): ${p.reason === 'never' ? 'none has ever succeeded' : p.reason === 'late' ? 'the last good one is too old' : 'the last run failed'}.`,
      dedupeKey: `backup_problem:${p.kind}:${p.reason}:${p.lastOkAt?.toISOString() ?? 'never'}`,
      now,
    });
  }
}
