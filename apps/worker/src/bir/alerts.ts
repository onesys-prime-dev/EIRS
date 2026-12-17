/** Alerts people must look at. The same alert is never raised twice (dedupe key per episode). */
import { uuidv7 } from '@eirs/shared';
import type { PrismaClient } from '@eirs/db';

export type Severity = 'SEV1' | 'SEV2' | 'SEV3' | 'SEV4';

export interface NewAlert {
  companyId: string | null;
  type: string;
  severity: Severity;
  message: string;
  dedupeKey: string;
  detail?: Record<string, unknown>;
  now: Date;
}

/** Returns true when this call created the alert. Messages carry no secrets and no personal data. */
export async function raiseAlert(db: Pick<PrismaClient, 'alert'>, a: NewAlert): Promise<boolean> {
  // MySQL treats NULLs as different in a unique key, so alerts of no company are checked by hand.
  if (a.companyId === null) {
    const found = await db.alert.findFirst({
      where: { companyId: null, dedupeKey: a.dedupeKey.slice(0, 150) },
      select: { id: true },
    });
    if (found) return false;
  }
  const r = await db.alert.createMany({
    data: [
      {
        id: uuidv7(),
        companyId: a.companyId,
        type: a.type,
        severity: a.severity,
        message: a.message.slice(0, 500),
        detail: (a.detail ?? undefined) as never,
        dedupeKey: a.dedupeKey.slice(0, 150),
        createdAt: a.now,
      },
    ],
    skipDuplicates: true,
  });
  return r.count === 1;
}

/** Marks open alerts of one type resolved (the cause is gone). */
export async function resolveAlerts(
  db: Pick<PrismaClient, 'alert'>,
  companyId: string | null,
  type: string,
  now: Date,
  exceptKey?: string,
): Promise<number> {
  const r = await db.alert.updateMany({
    where: {
      companyId,
      type,
      resolvedAt: null,
      ...(exceptKey ? { dedupeKey: { not: exceptKey } } : {}),
    },
    data: { resolvedAt: now },
  });
  return r.count;
}
