import type { PrismaClient } from '@eirs/db';

/** cleanup (hourly): removes sessions and tokens that can no longer be used. */
export async function runCleanup(
  db: PrismaClient,
  now = new Date(),
): Promise<{ sessions: number; tokens: number }> {
  // Ended sessions are kept a day for the "your sessions" screen and investigations.
  const dayAgo = new Date(now.getTime() - 24 * 3600_000);
  const sessions = await db.session.deleteMany({
    where: { OR: [{ expiresAt: { lt: dayAgo } }, { revokedAt: { lt: dayAgo } }] },
  });
  const tokens = await db.userToken.deleteMany({
    where: { OR: [{ expiresAt: { lt: dayAgo } }, { usedAt: { lt: dayAgo } }] },
  });
  return { sessions: sessions.count, tokens: tokens.count };
}
