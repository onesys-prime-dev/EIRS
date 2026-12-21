/**
 * Moves an e-document between states. Every move is one transaction that also writes the audit
 * record and the webhook message, so none of them can be missing (SEC-API-6, SEC-AL).
 */
import {
  appendAudit,
  enqueueWebhookEvent,
  resolveDocumentAlerts,
  type PrismaClient,
} from '@eirs/db';
import { raiseAlert, type Severity } from './alerts.js';

/** Waits after a failed try: 1, 5, 15, 60 minutes, then every hour (system-design §8.2). */
const WAIT_MINUTES = [1, 5, 15, 60];
export function retryDelayMs(attempts: number): number {
  return (WAIT_MINUTES[attempts - 1] ?? 60) * 60_000;
}

/** How long a lease on a claimed document lasts before another run may take it back. */
export const LEASE_MS = 5 * 60_000;

export interface EisRef {
  id: string;
  companyId: string;
  documentType: 'invoice' | 'memo';
  documentId: string;
  eisUniqueId: string;
  transClass: string;
  attempts: number;
}

const prefix = (e: EisRef) => (e.documentType === 'invoice' ? 'invoice' : 'memo');

export async function markRetrying(
  db: PrismaClient,
  e: EisRef,
  now: Date,
  delayMs = retryDelayMs(e.attempts),
): Promise<void> {
  await db.eisDocument.updateMany({
    where: { id: e.id, status: { in: ['sending', 'received'] } },
    data: { status: 'retrying', nextAttemptAt: new Date(now.getTime() + delayMs) },
  });
}

export interface FailureInfo {
  /** BIR's code or ours. */
  code: string;
  message: string;
  severity: Severity;
  alertType: string;
}

/** Needs a person: stops retrying, tells them, writes the audit record, and sends the webhook. */
export async function markFailed(
  db: PrismaClient,
  e: EisRef,
  f: FailureInfo,
  now: Date,
): Promise<void> {
  await db.$transaction(async (tx) => {
    const r = await tx.eisDocument.updateMany({
      where: { id: e.id, status: { notIn: ['registered', 'failed_needs_action', 'cancelled'] } },
      data: { status: 'failed_needs_action', nextAttemptAt: null },
    });
    if (r.count === 0) return;
    await appendAudit(tx, {
      companyId: e.companyId,
      actorType: 'system',
      actorName: 'EIRS sender',
      module: 'transmission',
      action: 'transmission.failed_needs_action',
      entityType: 'eis_document',
      entityId: e.id,
      after: { code: f.code, transClass: e.transClass, attempts: e.attempts },
    });
    // Only the latest failure of a document stays open.
    await resolveDocumentAlerts(tx, e.companyId, [e.id], now);
    await raiseAlert(tx, {
      companyId: e.companyId,
      type: f.alertType,
      severity: f.severity,
      message: f.message,
      dedupeKey: `${f.alertType}:${e.id}:${e.attempts}`,
      detail: { eisDocumentId: e.id, documentType: e.documentType, code: f.code },
      now,
    });
    await enqueueWebhookEvent(tx, e.companyId, `${prefix(e)}.transmission_failed`, {
      id: e.documentId,
      eisUniqueId: e.eisUniqueId,
      transClass: e.transClass,
      code: f.code,
    });
  });
}

/** BIR accepted it. When every e-document of the invoice or memo is in, the webhook goes out. */
export async function markRegistered(
  db: PrismaClient,
  e: EisRef,
  birReference: string | null,
  now: Date,
): Promise<void> {
  await db.$transaction(async (tx) => {
    const r = await tx.eisDocument.updateMany({
      where: { id: e.id, status: { not: 'registered' } },
      data: {
        status: 'registered',
        registeredAt: now,
        birReference,
        nextAttemptAt: null,
      },
    });
    if (r.count === 0) return;
    await resolveDocumentAlerts(tx, e.companyId, [e.id], now);
    const open = await tx.eisDocument.count({
      where: {
        documentType: e.documentType,
        documentId: e.documentId,
        status: { not: 'registered' },
      },
    });
    if (open === 0) {
      await enqueueWebhookEvent(tx, e.companyId, `${prefix(e)}.transmitted`, {
        id: e.documentId,
        status: 'registered',
      });
    }
  });
}
