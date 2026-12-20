/**
 * key-age (daily): reminds the operator to rotate the field-encryption key once a year
 * (security-baseline KM-2, docs/key-rotation.md). The job notes the day it first saw each active key
 * version; a year after, it raises one SEV-3 alert until a newer version is active. A key put in
 * place before this job existed counts from the day the job first ran.
 */
import type { KeyRing } from '@eirs/crypto';
import type { PrismaClient } from '@eirs/db';
import { raiseAlert, resolveAlerts } from '../bir/alerts.js';

const DAY = 86_400_000;
export const KEY_MAX_AGE_DAYS = 365;

export async function runKeyAge(
  db: PrismaClient,
  ring: KeyRing,
  now = new Date(),
): Promise<{ version: number; ageDays: number; alerted: boolean }> {
  const key = `field_key:${ring.active}`;
  const row = await db.systemStatus.findUnique({ where: { key } });
  const firstSeen = row?.lastOkAt ?? now;
  if (!row) {
    await db.systemStatus.createMany({
      data: [{ key, companyId: null, status: 'online', lastOkAt: now, updatedAt: now }],
      skipDuplicates: true,
    });
  }
  const ageDays = Math.floor((now.getTime() - firstSeen.getTime()) / DAY);
  const dedupeKey = `key_age:${ring.active}`;
  if (ageDays >= KEY_MAX_AGE_DAYS) {
    const created = await raiseAlert(db, {
      companyId: null,
      type: 'key_age',
      severity: 'SEV3',
      message: `The field-encryption key (version ${ring.active}) is over a year old. Rotate it (docs/key-rotation.md).`,
      dedupeKey,
      now,
    });
    return { version: ring.active, ageDays, alerted: created };
  }
  // This key is young (a rotation makes a new version): no alert is waiting.
  await resolveAlerts(db, null, 'key_age', now);
  return { version: ring.active, ageDays, alerted: false };
}
