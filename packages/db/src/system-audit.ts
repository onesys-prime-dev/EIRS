/**
 * Events of the whole installation (backups, restores, version changes) belong to no company. They
 * go to the platform chain, and are copied into the chain of every company the event concerns, so
 * that its administrator and auditor can see them (module 11).
 */
import type { PrismaClient } from './generated/client.js';
import { appendAudit, type AuditEntry } from './audit.js';
import { withTxRetry } from './tx.js';

export interface SystemEvent {
  action: string;
  module: string;
  entityType: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  /** Only companies that already existed then; every company when not given. */
  at?: Date;
}

/**
 * Appends the event to each company's chain and then the platform's, one transaction each so
 * chains are never locked together. The platform entry is last: it marks the event as recorded.
 */
export async function auditSystemEvent(
  db: PrismaClient,
  { at, ...event }: SystemEvent,
  actorName: string,
  onlyCompanies?: string[],
): Promise<void> {
  const companies = await db.company.findMany({
    where: {
      sandboxOf: null,
      ...(at ? { createdAt: { lte: at } } : {}),
      ...(onlyCompanies ? { id: { in: onlyCompanies } } : {}),
    },
    select: { id: true },
    orderBy: { id: 'asc' },
  });
  for (const companyId of [...companies.map((c) => c.id), null]) {
    const entry: AuditEntry = { ...event, companyId, actorType: 'system', actorName };
    await withTxRetry(() => db.$transaction((tx) => appendAudit(tx, entry)));
  }
}

/**
 * Records restores. The restore tool leaves a note of each (system_settings 'restore.<id>'); this
 * writes into the trail those not yet there, and says how many.
 */
export async function auditRestore(db: PrismaClient, onlyCompanies?: string[]): Promise<number> {
  const rows = await db.systemSetting.findMany({
    where: { key: { startsWith: 'restore.' } },
    orderBy: { updatedAt: 'asc' },
  });
  let recorded = 0;
  for (const row of rows) {
    const { id, ...what } = JSON.parse(row.value) as { id: string } & Record<string, unknown>;
    const done = await db.auditLog.count({ where: { companyId: null, entityId: id } });
    if (done > 0) continue;
    await auditSystemEvent(
      db,
      {
        module: 'backup',
        action: 'backup.restored',
        entityType: 'restore',
        entityId: id,
        after: what,
      },
      'backup tool',
      onlyCompanies,
    );
    recorded++;
  }
  return recorded;
}

const HISTORY_MS = 30 * 86_400_000;

/**
 * Writes each backup run into the audit trail once. The backup tool records its runs in
 * backup_runs and may not write the trail itself. A successful change-log copy (every 15 minutes)
 * stays in backup_runs only.
 */
export async function auditBackupRuns(
  db: PrismaClient,
  now = new Date(),
  onlyCompanies?: string[],
): Promise<number> {
  const runs = await db.backupRun.findMany({
    where: {
      startedAt: { gte: new Date(now.getTime() - HISTORY_MS) },
      NOT: { kind: 'binlog', status: 'ok' },
    },
    orderBy: { startedAt: 'asc' },
  });
  if (runs.length === 0) return 0;
  const recorded = await db.auditLog.findMany({
    where: { companyId: null, entityType: 'backup_run', entityId: { in: runs.map((r) => r.id) } },
    select: { entityId: true },
  });
  const done = new Set(recorded.map((r) => r.entityId));
  const todo = runs.filter((r) => !done.has(r.id));
  for (const r of todo) {
    await auditSystemEvent(
      db,
      {
        module: 'backup',
        action: r.status === 'ok' ? 'backup.completed' : 'backup.failed',
        entityType: 'backup_run',
        entityId: r.id,
        at: r.startedAt,
        after: {
          kind: r.kind,
          startedAt: r.startedAt,
          finishedAt: r.finishedAt,
          sizeBytes: r.sizeBytes,
          // The error text can name server paths; it stays in backup_runs.
        },
      },
      'backup tool',
      onlyCompanies,
    );
  }
  return todo.length;
}

/**
 * Records the version that is running when it differs from the last one recorded, after an update
 * or a roll-back. The first start records the version that was installed.
 */
export async function auditSoftwareVersion(
  db: PrismaClient,
  running: { version: string; release: string },
  onlyCompanies?: string[],
): Promise<boolean> {
  const settings = await db.systemSetting.findMany({
    where: { key: { in: ['software.version', 'software.release'] } },
  });
  const set = Object.fromEntries(settings.map((s) => [s.key, s.value]));
  const now = {
    version: String(set['software.version'] ?? running.version),
    release: String(set['software.release'] ?? running.release),
  };
  const last = await db.auditLog.findFirst({
    where: { companyId: null, action: 'software.version_changed' },
    orderBy: { seq: 'desc' },
    select: { afterJson: true },
  });
  const before = last?.afterJson as { version?: string; release?: string } | null | undefined;
  if (before?.version === now.version && before.release === now.release) return false;
  await auditSystemEvent(
    db,
    {
      module: 'system',
      action: 'software.version_changed',
      entityType: 'software',
      before: before ?? null,
      after: now,
    },
    'EIRS',
    onlyCompanies,
  );
  return true;
}
