/** Tells the client's administrators that an API key is about to stop working (SEC-API-2). */
import type { PrismaClient } from '@eirs/db';
import { manilaDate } from '@eirs/shared';
import type { Mailer } from '../../common/mailer.js';

const NOTICE_DAYS = 14;

/** One mail for each key, once. Returns how many keys were announced. */
export async function notifyExpiringKeys(
  db: PrismaClient,
  mailer: Mailer,
  appOrigin: string,
  now = new Date(),
): Promise<number> {
  const keys = await db.apiClient.findMany({
    where: {
      revokedAt: null,
      notifiedAt: null,
      expiresAt: { gt: now, lte: new Date(now.getTime() + NOTICE_DAYS * 86_400_000) },
    },
    include: { company: { select: { registeredName: true } } },
  });
  let sent = 0;
  for (const key of keys) {
    const admins = await db.userMembership.findMany({
      where: {
        companyId: key.companyId,
        status: 'active',
        role: { code: 'client_admin' },
        user: { status: 'active' },
      },
      include: { user: { select: { email: true } } },
    });
    let delivered = false;
    for (const { user } of admins) {
      delivered =
        (await mailer.send(
          user.email,
          `API key "${key.name}" expires on ${manilaDate(key.expiresAt)}`,
          `The API key "${key.name}" (${key.keyId}) of ${key.company.registeredName} stops working on ${manilaDate(key.expiresAt)}.\n\n` +
            `Rotate it before then under API keys: ${appOrigin}/settings/api\n` +
            'The old key keeps working for a while after a rotation, so the POS can be changed over.',
        )) || delivered;
    }
    // Left unmarked when no mail went out, so the next round tries again.
    if (delivered) {
      await db.apiClient.update({ where: { id: key.id }, data: { notifiedAt: now } });
      sent += 1;
    }
  }
  return sent;
}
