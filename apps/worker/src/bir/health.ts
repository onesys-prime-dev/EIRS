/**
 * bir-health (every 60 seconds): signs in to BIR for each company that has a credential and sets
 * the Online / Offline / Degraded light (system-design §8.4). Also the 24-hour and 48-hour queue
 * age alerts (every 15 minutes).
 */
import { BirError } from '@eirs/bir-adapter';
import { logger } from '../logger.js';
import { raiseAlert, resolveAlerts } from './alerts.js';
import type { BirContext } from './context.js';

/** Offline when the last good sign-in is older than this. */
export const OFFLINE_AFTER_MS = 120_000;
/** Degraded when the oldest document has waited longer than this, or any needs action. */
export const DEGRADED_WAIT_MS = 30 * 60_000;

export interface HealthResult {
  checked: number;
  online: number;
  offline: number;
  degraded: number;
}

export function indicatorKey(companyId: string, environment: string): string {
  return `bir:${companyId}:${environment}`;
}

export async function runHealth(ctx: BirContext): Promise<HealthResult> {
  const now = ctx.now();
  const r: HealthResult = { checked: 0, online: 0, offline: 0, degraded: 0 };
  const withCred = await ctx.db.birCredential.findMany({
    where: { status: 'active' },
    select: { companyId: true },
    distinct: ['companyId'],
  });
  const companies = await ctx.db.company.findMany({
    where: { id: { in: withCred.map((c) => c.companyId) } },
    select: { id: true, eisCertNumber: true, birEnvironment: true, sandboxOf: true },
  });
  for (const company of companies) {
    const key = indicatorKey(company.id, company.birEnvironment);
    let ok = false;
    let reason = 'not set up';
    try {
      const client = await ctx.probeClient(company);
      if (client) {
        reason = 'sign-in failed';
        await ctx.pace(company);
        await client.login(true);
        ok = true;
        reason = '';
      }
    } catch (e) {
      reason = e instanceof BirError ? `${e.kind}${e.code ? ` ${e.code}` : ''}` : 'error';
    }
    // Nothing to report for a company that has no credential or address yet.
    if (reason === 'not set up') continue;
    r.checked++;

    const previous = await ctx.db.systemStatus.findUnique({ where: { key } });
    const lastOkAt = ok ? now : (previous?.lastOkAt ?? null);
    let status: 'online' | 'offline' | 'degraded';
    if (!ok) {
      const since = lastOkAt ? now.getTime() - lastOkAt.getTime() : Infinity;
      // A blip is not an outage: keep the old light until two minutes without a good sign-in.
      status = since > OFFLINE_AFTER_MS ? 'offline' : (previous?.status ?? 'offline');
    } else {
      const [failed, oldest] = await Promise.all([
        ctx.db.eisDocument.count({
          where: { companyId: company.id, status: 'failed_needs_action' },
        }),
        ctx.db.eisDocument.findFirst({
          where: { companyId: company.id, status: { in: ['pending', 'retrying', 'sending'] } },
          orderBy: { createdAt: 'asc' },
          select: { createdAt: true },
        }),
      ]);
      const waited = oldest ? now.getTime() - oldest.createdAt.getTime() : 0;
      status = failed > 0 || waited > DEGRADED_WAIT_MS ? 'degraded' : 'online';
    }
    r[status]++;
    const data = {
      companyId: company.id,
      status,
      lastOkAt,
      lastErrorAt: ok ? (previous?.lastErrorAt ?? null) : now,
      detail: ok ? undefined : { reason },
      updatedAt: now,
    };
    await ctx.db.systemStatus.upsert({
      where: { key },
      create: { key, ...data, detail: data.detail as never },
      update: { ...data, detail: (data.detail ?? null) as never },
    });
  }
  return r;
}

/**
 * 24 hours without BIR having received it: SEV3. 48 hours: SEV2 (BIR's limit is 3 days). Waiting
 * for BIR's registration after it received the document does not count. Cancelled documents are
 * not counted.
 */
export async function runQueueAgeAlerts(ctx: BirContext): Promise<number> {
  const now = ctx.now();
  let raised = 0;
  const waiting = await ctx.db.eisDocument.groupBy({
    by: ['companyId'],
    where: {
      status: { in: ['pending', 'retrying', 'sending', 'failed_needs_action'] },
    },
    _min: { createdAt: true },
  });
  const companiesWithQueue = new Set<string>();
  for (const w of waiting) {
    companiesWithQueue.add(w.companyId);
    const oldest = await ctx.db.eisDocument.findMany({
      where: {
        companyId: w.companyId,
        status: { in: ['pending', 'retrying', 'sending', 'failed_needs_action'] },
      },
      orderBy: { createdAt: 'asc' },
      take: 50,
    });
    // Skip the ones whose invoice or memo was cancelled before sending.
    let first: (typeof oldest)[number] | undefined;
    for (const e of oldest) {
      const cancelled =
        e.documentType === 'invoice'
          ? await ctx.db.invoice.count({ where: { id: e.documentId, status: 'cancelled' } })
          : await ctx.db.memo.count({ where: { id: e.documentId, status: 'cancelled' } });
      if (cancelled === 0) {
        first = e;
        break;
      }
    }
    if (!first) continue;
    const age = now.getTime() - first.createdAt.getTime();
    const sev = age > 48 * 3600_000 ? 'SEV2' : age > 24 * 3600_000 ? 'SEV3' : null;
    if (!sev) {
      await resolveAlerts(ctx.db, w.companyId, 'queue_age', now);
      continue;
    }
    const hours = sev === 'SEV2' ? 48 : 24;
    if (
      await raiseAlert(ctx.db, {
        companyId: w.companyId,
        type: 'queue_age',
        severity: sev,
        message: `An e-document has waited more than ${hours} hours without being registered by BIR.`,
        dedupeKey: `queue_age:${hours}:${first.id}`,
        detail: { eisDocumentId: first.id },
        now,
      })
    ) {
      raised++;
      logger.warn(
        { job: 'queue-age-alerts', companyId: w.companyId, severity: sev },
        'queue is old',
      );
    }
  }
  // Companies whose queue has cleared.
  const open = await ctx.db.alert.findMany({
    where: { type: 'queue_age', resolvedAt: null },
    select: { companyId: true },
    distinct: ['companyId'],
  });
  for (const o of open) {
    if (o.companyId && !companiesWithQueue.has(o.companyId)) {
      await resolveAlerts(ctx.db, o.companyId, 'queue_age', now);
    }
  }
  return raised;
}
