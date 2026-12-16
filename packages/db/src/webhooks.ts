/**
 * Queues a webhook message. Call it inside the transaction that makes the change, so a message is
 * queued exactly when the change is saved; the worker sends it (SEC-API-6).
 */
import { uuidv7, type WebhookEvent } from '@eirs/shared';
import type { Prisma } from './generated/client.js';

/** The two calls made here; both the plain client and the company-filtered one have them. */
export interface WebhookTx {
  webhook: {
    findMany(args: {
      where: Prisma.WebhookWhereInput;
      select: { id: true; events: true };
    }): PromiseLike<{ id: string; events: unknown }[]>;
  };
  webhookDelivery: {
    createMany(args: { data: Prisma.WebhookDeliveryCreateManyInput[] }): PromiseLike<unknown>;
  };
}

export async function enqueueWebhookEvent(
  tx: WebhookTx,
  companyId: string,
  type: WebhookEvent | 'webhook.test',
  data: Record<string, string | null>,
  /** For a test message: only this webhook, whatever it is subscribed to. */
  onlyWebhookId?: string,
): Promise<number> {
  const webhooks = await tx.webhook.findMany({
    where: { companyId, status: 'active', ...(onlyWebhookId && { id: onlyWebhookId }) },
    select: { id: true, events: true },
  });
  const wanted = onlyWebhookId
    ? webhooks
    : webhooks.filter((w) => (w.events as string[]).includes(type));
  if (wanted.length === 0) return 0;
  const eventId = uuidv7();
  const now = new Date();
  await tx.webhookDelivery.createMany({
    data: wanted.map((w) => ({
      id: uuidv7(),
      companyId,
      webhookId: w.id,
      eventId,
      eventType: type,
      payload: { id: eventId, type, createdAt: now.toISOString(), data },
      nextAttemptAt: now,
      createdAt: now,
    })),
  });
  return wanted.length;
}
