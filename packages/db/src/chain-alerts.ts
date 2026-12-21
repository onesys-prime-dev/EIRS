/**
 * An audit chain that fails its check means a recorded entry was changed, removed or added
 * (SEC-AL-2, LG-2). The highest alert goes to the company whose trail it is; the platform's own
 * chain raises one with no company. Nothing clears it: a chain does not mend itself.
 */
import { uuidv7 } from '@eirs/shared';
import { PLATFORM_KEY } from './audit.js';
import type { Prisma } from './generated/client.js';

/** The plain client or a transaction. */
interface AlertStore {
  alert: {
    findFirst(args: Prisma.AlertFindFirstArgs): PromiseLike<unknown>;
    createMany(args: Prisma.AlertCreateManyArgs): PromiseLike<unknown>;
  };
}

/** Raised once for each place a chain breaks, however often it is checked. */
export async function raiseChainAlert(
  db: AlertStore,
  companyKey: string,
  brokenAt: string | undefined,
  now: Date,
): Promise<void> {
  const companyId = companyKey === PLATFORM_KEY ? null : companyKey;
  const dedupeKey = `audit_chain_broken:${companyKey}:${brokenAt ?? '?'}`;
  // MySQL treats NULLs as different in a unique key, so an alert of no company is checked by hand.
  if (companyId === null && (await db.alert.findFirst({ where: { companyId, dedupeKey } }))) return;
  await db.alert.createMany({
    data: [
      {
        id: uuidv7(),
        companyId,
        type: 'audit_chain_broken',
        severity: 'SEV1',
        message: `The audit trail failed its check${brokenAt ? ` at entry ${brokenAt}` : ''}: a recorded entry was changed, removed or added. Contact support.`,
        detail: { brokenAt: brokenAt ?? null },
        dedupeKey,
        createdAt: now,
      },
    ],
    skipDuplicates: true,
  });
}
