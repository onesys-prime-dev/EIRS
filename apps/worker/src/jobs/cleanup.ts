import type { PrismaClient } from '@eirs/db';

/** cleanup (hourly): removes what is past its use (data-model, retention). */
export async function runCleanup(
  db: PrismaClient,
  now = new Date(),
): Promise<{ sessions: number; tokens: number; webhookDeliveries: number }> {
  // Ended sessions are kept a day for the "your sessions" screen and investigations.
  const dayAgo = new Date(now.getTime() - 24 * 3600_000);
  const sessions = await db.session.deleteMany({
    where: { OR: [{ expiresAt: { lt: dayAgo } }, { revokedAt: { lt: dayAgo } }] },
  });
  const tokens = await db.userToken.deleteMany({
    where: { OR: [{ expiresAt: { lt: dayAgo } }, { usedAt: { lt: dayAgo } }] },
  });
  const webhookDeliveries = await db.webhookDelivery.deleteMany({
    where: {
      status: { not: 'pending' },
      createdAt: { lt: new Date(now.getTime() - 90 * 24 * 3600_000) },
    },
  });
  return {
    sessions: sessions.count,
    tokens: tokens.count,
    webhookDeliveries: webhookDeliveries.count,
  };
}
