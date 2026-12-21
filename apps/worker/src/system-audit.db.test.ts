/**
 * Backups and version changes in the audit trail (D-010), against DB_TEST_NAME. Only one company's
 * chain is written besides the platform's: the test database holds many leftover companies.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  auditBackupRuns,
  auditRestore,
  auditSoftwareVersion,
  createPrismaClient,
  loadEnv,
  verifyChain,
  type PrismaClient,
} from '@eirs/db';
import { uuidv7 } from '@eirs/shared';

loadEnv();
const ids: string[] = [];
let app: PrismaClient;
let owner: PrismaClient;
let companyId: string;

beforeAll(async () => {
  const database = process.env.DB_TEST_NAME;
  app = createPrismaClient({ role: 'app', database, connectionLimit: 2 });
  owner = createPrismaClient({ role: 'migrator', database, connectionLimit: 2 });
  const company = await app.company.findFirstOrThrow({
    where: { sandboxOf: null },
    orderBy: { createdAt: 'desc' },
  });
  companyId = company.id;
});

afterAll(async () => {
  await owner.backupRun.deleteMany({ where: { id: { in: ids } } });
  await owner.$disconnect();
  await app.$disconnect();
});

const run = async (kind: 'full' | 'binlog', status: 'ok' | 'failed') => {
  const id = uuidv7();
  ids.push(id);
  await owner.backupRun.create({
    data: { id, kind, status, startedAt: new Date(), error: status === 'ok' ? null : 'disk full' },
  });
  return id;
};
const entries = (entityId: string, company: string | null) =>
  app.auditLog.findMany({ where: { companyId: company, entityId } });

describe('the audit trail of the installation (D-010)', () => {
  it('records backups once, in the platform chain and the company’s', async () => {
    const full = await run('full', 'ok');
    const failed = await run('binlog', 'failed');
    const routine = await run('binlog', 'ok');
    await auditBackupRuns(app, new Date(), [companyId]);
    expect(await auditBackupRuns(app, new Date(), [companyId])).toBe(0);

    for (const chain of [companyId, null]) {
      expect((await entries(full, chain)).map((e) => e.action)).toEqual(['backup.completed']);
      expect((await entries(failed, chain)).map((e) => e.action)).toEqual(['backup.failed']);
      expect(await entries(routine, chain)).toEqual([]);
    }
    expect((await verifyChain(app, companyId)).ok).toBe(true);
  });

  it('records a restore once, from the note the restore tool leaves', async () => {
    const id = uuidv7();
    const value = JSON.stringify({ id, fullFrom: '2026-12-21T00:00:00Z', documents: 3 });
    await owner.systemSetting.upsert({
      where: { key: 'restore.last' },
      create: { key: 'restore.last', value },
      update: { value },
    });
    expect(await auditRestore(app, [companyId])).toBe(true);
    expect(await auditRestore(app, [companyId])).toBe(false);
    expect((await entries(id, companyId)).map((e) => e.action)).toEqual(['backup.restored']);
    await owner.systemSetting.delete({ where: { key: 'restore.last' } });
  });

  it('records a version once when it changes', async () => {
    const release = `test-${uuidv7()}`;
    const running = { version: '9.9.9', release };
    expect(await auditSoftwareVersion(app, running, [companyId])).toBe(true);
    expect(await auditSoftwareVersion(app, running, [companyId])).toBe(false);
    expect(await auditSoftwareVersion(app, { ...running, version: '9.9.10' }, [companyId])).toBe(
      true,
    );
    const last = await app.auditLog.findFirstOrThrow({
      where: { companyId, action: 'software.version_changed' },
      orderBy: { seq: 'desc' },
    });
    expect(last.afterJson).toMatchObject({ version: '9.9.10', release });
    expect(last.beforeJson).toMatchObject({ version: '9.9.9', release });
  });
});
