/**
 * webhook-deliver against DB_TEST_NAME (SEC-API-6): signed messages, growing waits, giving up.
 * All data is made up; the receiver is a server inside the test.
 */
import { randomBytes, randomInt } from 'node:crypto';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  encryptField,
  hmacSha256,
  KeyRing,
  outboundPolicy,
  type OutboundPolicy,
} from '@eirs/crypto';
import { createPrismaClient, enqueueWebhookEvent, loadEnv, type PrismaClient } from '@eirs/db';
import { uuidv7 } from '@eirs/shared';
import { runWebhookDeliver, type DeliveryOptions } from './jobs/webhook-deliver.js';

loadEnv();
const fieldKeys = KeyRing.fromEnv(randomBytes(32).toString('base64'));
const secret = 'whsec_test';
const received: { headers: IncomingHttpHeaders; body: string }[] = [];
let answer = 200;
const server = createServer((req, res) => {
  let body = '';
  req.on('data', (c: Buffer) => (body += c.toString()));
  req.on('end', () => {
    received.push({ headers: req.headers, body });
    res.statusCode = answer;
    res.end();
  });
});
/** Lets the job reach the receiver on this machine; the real policy never would. */
const local: OutboundPolicy = { plainHttp: true, allows: (a) => a === '127.0.0.1' };

let db: PrismaClient;
let companyId: string;
let webhookId: string;

beforeAll(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
  db = createPrismaClient({ role: 'app', database: process.env.DB_TEST_NAME, connectionLimit: 3 });
  companyId = uuidv7();
  webhookId = uuidv7();
  await db.company.create({
    data: {
      id: companyId,
      registeredName: 'Webhook Test Co',
      tin: String(randomInt(100_000_000, 999_999_999)),
      headOfficeBranchCode: '00000',
      rdoCode: '050',
      addressLine: 'Line',
      city: 'City',
      province: 'Province',
      zip: '1000',
      vatRegistered: true,
    },
  });
  await db.webhook.create({
    data: {
      id: webhookId,
      companyId,
      url,
      events: ['invoice.cancelled'],
      secretEnc: encryptField(fieldKeys, secret, {
        companyId,
        table: 'webhooks',
        column: 'secret',
        rowId: webhookId,
      }),
    },
  });
});

afterAll(async () => {
  await db.webhookDelivery.deleteMany({ where: { companyId } });
  await db.$disconnect();
  server.close();
});

/** Queues one message and puts it at the front of the queue. */
async function queue(): Promise<string> {
  await db.$transaction((tx) =>
    enqueueWebhookEvent(tx, companyId, 'invoice.cancelled', { invoiceId: uuidv7() }),
  );
  const row = await db.webhookDelivery.findFirstOrThrow({
    where: { webhookId, status: 'pending' },
    orderBy: { createdAt: 'desc' },
  });
  await db.webhookDelivery.update({
    where: { id: row.id },
    data: { nextAttemptAt: new Date('2000-01-01T00:00:00Z') },
  });
  return row.id;
}

const run = (more: Partial<DeliveryOptions> = {}) =>
  runWebhookDeliver(db, { fieldKeys, mode: 'A', policy: local, ...more });
const row = (id: string) => db.webhookDelivery.findUniqueOrThrow({ where: { id } });
const minutesFromNow = (d: Date) => Math.round((d.getTime() - Date.now()) / 60_000);

describe('webhook-deliver', () => {
  it('sends a signed message once', async () => {
    const id = await queue();
    await run();
    expect(await row(id)).toMatchObject({ status: 'delivered', attempt: 1, responseStatus: 200 });
    const sent = received.at(-1)!;
    const [t, v1] = String(sent.headers['eirs-signature']).split(',');
    const time = t!.slice(2);
    expect(v1).toBe(
      `v1=${hmacSha256(Buffer.from(secret), `${time}.${sent.body}`).toString('hex')}`,
    );
    expect(Math.abs(Number(time) * 1000 - Date.now())).toBeLessThan(60_000);
    expect(sent.headers['eirs-event-id']).toBe((JSON.parse(sent.body) as { id: string }).id);
    const count = received.length;
    await run();
    expect(received).toHaveLength(count);
  });

  it('tries again with growing waits, and gives up after a day', async () => {
    answer = 500;
    const id = await queue();
    for (const [attempt, minutes] of [
      [1, 1],
      [2, 5],
      [3, 15],
      [4, 60],
      [5, 60],
    ] as const) {
      await db.webhookDelivery.update({
        where: { id },
        data: { nextAttemptAt: new Date('2000-01-01T00:00:00Z') },
      });
      await run();
      const d = await row(id);
      expect([d.status, d.attempt, minutesFromNow(d.nextAttemptAt)]).toEqual([
        'pending',
        attempt,
        minutes,
      ]);
    }
    await db.webhookDelivery.update({
      where: { id },
      data: {
        nextAttemptAt: new Date('2000-01-01T00:00:00Z'),
        createdAt: new Date(Date.now() - 25 * 3600_000),
      },
    });
    await run();
    expect(await row(id)).toMatchObject({ status: 'failed', responseStatus: 500 });
    answer = 200;
  });

  it('never calls this machine under the real policy', async () => {
    const id = await queue();
    const count = received.length;
    await run({ policy: outboundPolicy(true) });
    expect(await row(id)).toMatchObject({ status: 'pending', responseStatus: null });
    expect(received).toHaveLength(count);
  });
});
