/**
 * Where a client is told about its documents (SEC-API-6, API-7). The signing secret is shown
 * once and stored encrypted; the worker does the sending.
 */
import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post } from '@nestjs/common';
import { z } from 'zod';
import {
  createWebhookSecret,
  encryptField,
  outboundPolicy,
  OutboundRefused,
  outboundUrl,
} from '@eirs/crypto';
import { enqueueWebhookEvent } from '@eirs/db';
import { AppError, uuidv7, WEBHOOK_EVENTS } from '@eirs/shared';
import { AuditService } from '../../common/audit.service.js';
import { auth, companyId } from '../../common/context.js';
import { RequirePermission } from '../../common/decorators.js';
import { TenantDb } from '../../common/tenant-db.js';
import { ZodPipe } from '../../common/zod.pipe.js';
import { CONFIG, type AppConfig } from '../../config.js';
import { IdParam } from '../invoices/invoice.schema.js';

const MAX_WEBHOOKS = 10;

const Url = z.string().trim().min(1).max(500);
const Events = z
  .array(z.enum(WEBHOOK_EVENTS))
  .min(1)
  .refine((e) => new Set(e).size === e.length, 'An event is listed twice');
const Create = z
  .object({ url: Url, events: Events, allowPrivateNetwork: z.boolean().default(false) })
  .strict();
const Change = z
  .object({
    url: Url,
    events: Events,
    allowPrivateNetwork: z.boolean(),
    status: z.enum(['active', 'disabled']),
  })
  .partial()
  .strict();

interface WebhookRow {
  id: string;
  url: string;
  events: unknown;
  allowPrivateNetwork: boolean;
  status: 'active' | 'disabled';
  createdAt: Date;
}

/** Never the secret. */
const view = (w: WebhookRow) => ({
  id: w.id,
  url: w.url,
  events: w.events as string[],
  allowPrivateNetwork: w.allowPrivateNetwork,
  status: w.status,
  createdAt: w.createdAt,
});

@Controller('api/webhooks')
export class WebhooksController {
  constructor(
    @Inject(TenantDb) private readonly tdb: TenantDb,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(CONFIG) private readonly cfg: AppConfig,
  ) {}

  @Get()
  @RequirePermission('webhook.manage')
  async list() {
    const rows = await this.tdb.get().webhook.findMany({ orderBy: { createdAt: 'asc' } });
    return rows.map(view);
  }

  @Post()
  @RequirePermission('webhook.manage')
  async create(@Body(new ZodPipe(Create)) b: z.infer<typeof Create>) {
    this.check(b.url, b.allowPrivateNetwork);
    const db = this.tdb.get();
    if ((await db.webhook.count()) >= MAX_WEBHOOKS) {
      throw new AppError('CONFLICT', undefined, `No more than ${MAX_WEBHOOKS} webhooks.`);
    }
    const id = uuidv7();
    const secret = createWebhookSecret();
    const by = auth().user.id;
    const row = await db.$transaction(async (tx) => {
      const created = await tx.webhook.create({
        data: {
          id,
          companyId: companyId(),
          url: b.url,
          events: b.events,
          allowPrivateNetwork: b.allowPrivateNetwork,
          secretEnc: this.seal(id, secret),
          createdBy: by,
          updatedBy: by,
        },
      });
      await this.record(tx, 'webhook.create', id, view(created));
      return created;
    });
    return { ...view(row), secret };
  }

  @Patch(':id')
  @RequirePermission('webhook.manage')
  change(
    @Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>,
    @Body(new ZodPipe(Change)) b: z.infer<typeof Change>,
  ) {
    return this.tdb.get().$transaction(async (tx) => {
      const before = await tx.webhook.findUnique({ where: { id: p.id } });
      if (!before) throw new AppError('NOT_FOUND');
      this.check(b.url ?? before.url, b.allowPrivateNetwork ?? before.allowPrivateNetwork);
      const after = await tx.webhook.update({
        where: { id: p.id },
        data: { ...b, updatedBy: auth().user.id },
      });
      await this.record(tx, 'webhook.update', p.id, view(after), view(before));
      return view(after);
    });
  }

  /** A new signing secret; the old one stops at once. */
  @Post(':id/secret')
  @RequirePermission('webhook.manage')
  newSecret(@Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>) {
    const secret = createWebhookSecret();
    return this.tdb.get().$transaction(async (tx) => {
      const found = await tx.webhook.findUnique({ where: { id: p.id } });
      if (!found) throw new AppError('NOT_FOUND');
      await tx.webhook.update({
        where: { id: p.id },
        data: { secretEnc: this.seal(p.id, secret), updatedBy: auth().user.id },
      });
      await this.record(tx, 'webhook.secret', p.id);
      return { ...view(found), secret };
    });
  }

  /** Queues a test message, sent like any other. */
  @Post(':id/test')
  @RequirePermission('webhook.manage')
  @HttpCode(202)
  async test(@Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>) {
    const queued = await this.tdb.get().$transaction(async (tx) => {
      return enqueueWebhookEvent(tx, companyId(), 'webhook.test', {}, p.id);
    });
    if (queued === 0) throw new AppError('NOT_FOUND', undefined, 'No active webhook to test.');
    return { queued };
  }

  @Get(':id/deliveries')
  @RequirePermission('webhook.manage')
  async deliveries(@Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>) {
    const db = this.tdb.get();
    if (!(await db.webhook.findUnique({ where: { id: p.id } }))) throw new AppError('NOT_FOUND');
    const rows = await db.webhookDelivery.findMany({
      where: { webhookId: p.id },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return rows.map((d) => ({
      id: d.id,
      eventId: d.eventId,
      eventType: d.eventType,
      status: d.status,
      attempts: d.attempt,
      responseStatus: d.responseStatus,
      createdAt: d.createdAt,
      deliveredAt: d.deliveredAt,
      nextAttemptAt: d.status === 'pending' ? d.nextAttemptAt : null,
    }));
  }

  /** Only a client's own server may call into its own network. */
  private check(url: string, allowPrivateNetwork: boolean): void {
    if (allowPrivateNetwork && this.cfg.mode !== 'A') {
      throw new AppError(
        'VALIDATION_FAILED',
        'allowPrivateNetwork',
        'Only a server installed at your site can call your own network.',
      );
    }
    try {
      outboundUrl(url, outboundPolicy(allowPrivateNetwork));
    } catch (e) {
      if (e instanceof OutboundRefused) {
        throw new AppError('VALIDATION_FAILED', 'url', e.message);
      }
      throw e;
    }
  }

  private seal(id: string, secret: string) {
    return encryptField(this.cfg.fieldKeys, secret, {
      companyId: companyId(),
      table: 'webhooks',
      column: 'secret',
      rowId: id,
    });
  }

  private record(
    tx: Parameters<AuditService['record']>[0],
    action: string,
    id: string,
    after?: object,
    before?: object,
  ) {
    return this.audit.record(tx, {
      companyId: companyId(),
      module: 'integration',
      action,
      entityType: 'webhook',
      entityId: id,
      ...(before && { before: { ...before } }),
      ...(after && { after: { ...after } }),
    });
  }
}
