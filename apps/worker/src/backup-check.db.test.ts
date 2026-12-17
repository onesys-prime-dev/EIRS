/**
 * The backup watch against DB_TEST_NAME. The reports are written as the schema owner: the app
 * may only read them. The times are far in the future, so other reports here do not matter.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrismaClient, loadEnv, type PrismaClient } from '@eirs/db';
import { uuidv7 } from '@eirs/shared';
import { raiseBackupAlerts, runBackupCheck } from './jobs/backup-check.js';

loadEnv();
const now = new Date('2199-01-02T00:00:00Z');
const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
const ids: string[] = [];
let app: PrismaClient;
let owner: PrismaClient;

const report = async (
  kind: 'full' | 'binlog' | 'files',
  minutes: number,
  status: 'ok' | 'failed',
) => {
  const id = uuidv7();
  ids.push(id);
  await owner.backupRun.create({ data: { id, kind, startedAt: ago(minutes), status } });
};

beforeAll(() => {
  const database = process.env.DB_TEST_NAME;
  app = createPrismaClient({ role: 'app', database, connectionLimit: 2 });
  owner = createPrismaClient({ role: 'migrator', database, connectionLimit: 2 });
});

afterAll(async () => {
  await owner.backupRun.deleteMany({ where: { id: { in: ids } } });
  await owner.$disconnect();
  await app.$disconnect();
});

describe('backup-check', () => {
  it('is quiet while every backup is recent', async () => {
    await report('full', 25 * 60, 'ok');
    await report('files', 25 * 60, 'ok');
    await report('binlog', 14, 'ok');
    expect(await runBackupCheck(app, now)).toEqual([]);
  });

  it('reports a late change log and a failed run', async () => {
    await report('full', 1, 'failed');
    const later = new Date(now.getTime() + 5 * 60_000);
    expect(await runBackupCheck(app, later)).toEqual([
      { kind: 'binlog', reason: 'late', lastOkAt: ago(14) },
      { kind: 'full', reason: 'failed', lastOkAt: ago(25 * 60) },
    ]);
  });

  it('raises one alert per problem and last good time, not one an hour', async () => {
    const last = new Date(Date.now() - 3 * 3600_000);
    const problems = [{ kind: 'binlog' as const, reason: 'late' as const, lastOkAt: last }];
    await raiseBackupAlerts(app, problems);
    await raiseBackupAlerts(app, problems);
    const rows = await app.alert.findMany({
      where: {
        companyId: null,
        type: 'backup_problem',
        dedupeKey: { contains: last.toISOString() },
      },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.severity).toBe('SEV2');
  });
});
