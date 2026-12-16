/**
 * webhook-deliver (every 10 seconds): sends queued messages, signed, and tries again with growing
 * waits for a day (system-design §9).
 */
import {
  decryptField,
  outboundPolicy,
  safePost,
  webhookSignature,
  type KeyRing,
  type OutboundPolicy,
} from '@eirs/crypto';
import type { PrismaClient } from '@eirs/db';
import { logger } from '../logger.js';

const BATCH = 50;
const AT_ONCE = 10;
/** Long enough that a delivery in progress is not picked up again. */
const CLAIM_MS = 60_000;
const WAIT_MINUTES = [1, 5, 15, 60];
const GIVE_UP_MS = 24 * 3600_000;

export interface DeliveryOptions {
  fieldKeys: KeyRing;
  /** A server at the client's site may call the client's own network when a webhook says so. */
  mode: 'A' | 'B';
  /** Tests only: the real policy never allows this machine. */
  policy?: OutboundPolicy;
  now?: () => Date;
}

export interface DeliveryResult {
  delivered: number;
  retrying: number;
  failed: number;
}

export async function runWebhookDeliver(
  db: PrismaClient,
  opts: DeliveryOptions,
): Promise<DeliveryResult> {
  const now = opts.now ?? (() => new Date());
  const due = await db.webhookDelivery.findMany({
    where: { status: 'pending', nextAttemptAt: { lte: now() } },
    orderBy: { nextAttemptAt: 'asc' },
    take: BATCH,
    include: { webhook: true },
  });
  const result: DeliveryResult = { delivered: 0, retrying: 0, failed: 0 };

  const send = async (d: (typeof due)[number]) => {
    // Claimed first, so two workers never send the same one.
    const claimed = await db.webhookDelivery.updateMany({
      where: { id: d.id, status: 'pending', nextAttemptAt: d.nextAttemptAt },
      data: { nextAttemptAt: new Date(now().getTime() + CLAIM_MS) },
    });
    if (claimed.count !== 1) return;

    const attempt = d.attempt + 1;
    let status: number | null = null;
    let problem: string | null = null;
    if (d.webhook.status === 'active') {
      try {
        const secret = decryptField(opts.fieldKeys, Buffer.from(d.webhook.secretEnc), {
          companyId: d.companyId,
          table: 'webhooks',
          column: 'secret',
          rowId: d.webhookId,
        });
        const body = JSON.stringify(d.payload);
        status = await safePost(
          d.webhook.url,
          body,
          {
            'content-type': 'application/json',
            'user-agent': 'EIRS-Webhook/1',
            'eirs-event-id': d.eventId,
            'eirs-signature': webhookSignature(secret, body, now()),
          },
          opts.policy ?? outboundPolicy(opts.mode === 'A' && d.webhook.allowPrivateNetwork),
        );
      } catch (e) {
        problem = e instanceof Error ? e.message : String(e);
      }
    }

    const ok = status !== null && status >= 200 && status < 300;
    const tooOld = now().getTime() - d.createdAt.getTime() >= GIVE_UP_MS;
    const giveUp = !ok && (tooOld || d.webhook.status !== 'active');
    const wait = WAIT_MINUTES[Math.min(attempt, WAIT_MINUTES.length) - 1]!;
    await db.webhookDelivery.update({
      where: { id: d.id },
      data: {
        attempt,
        responseStatus: status,
        status: ok ? 'delivered' : giveUp ? 'failed' : 'pending',
        deliveredAt: ok ? now() : null,
        nextAttemptAt: new Date(now().getTime() + wait * 60_000),
      },
    });
    if (ok) result.delivered += 1;
    else if (giveUp) result.failed += 1;
    else result.retrying += 1;
    if (!ok) {
      logger.warn(
        { event: 'webhook_not_delivered', deliveryId: d.id, attempt, status, problem, giveUp },
        'webhook',
      );
    }
  };

  for (let i = 0; i < due.length; i += AT_ONCE) {
    await Promise.all(due.slice(i, i + AT_ONCE).map(send));
  }
  return result;
}
