/**
 * bir-result (every 15 seconds): asks BIR what became of each batch and settles every document in
 * it. Asking is always safe to repeat (system-design §8.2).
 */
import { BirError, classifyResultCode, type DocResult } from '@eirs/bir-adapter';
import type { TransmissionBatch } from '@eirs/db';
import { logger } from '../logger.js';
import { raiseAlert } from './alerts.js';
import type { BirContext } from './context.js';
import { markFailed, markRegistered, markRetrying, type EisRef } from './transitions.js';

/** Waits between questions about a batch that is still processing. */
const INQUIRY_WAIT_MS = [15_000, 60_000, 5 * 60_000, 15 * 60_000];
const LONG_WAIT_MS = 3600_000;
/** A batch BIR still has not finished after this long is a SEV-2. */
const STUCK_AFTER_MS = 72 * 3600_000;

export interface ResultSummary {
  asked: number;
  registered: number;
  rejected: number;
  resend: number;
  waiting: number;
}

export async function runResults(ctx: BirContext): Promise<ResultSummary> {
  const now = ctx.now();
  const s: ResultSummary = { asked: 0, registered: 0, rejected: 0, resend: 0, waiting: 0 };
  const batches = await ctx.db.transmissionBatch.findMany({
    where: { status: 'submitted', nextInquiryAt: { lte: now } },
    orderBy: { nextInquiryAt: 'asc' },
    take: 50,
  });
  // Different companies are independent; within one company BIR's sandbox allows one call per
  // 10 seconds, so they go one after the other.
  for (const b of batches) {
    try {
      await settle(ctx, b, s);
    } catch (e) {
      logger.error({ job: 'bir-result', batch: b.id, err: (e as Error).message }, 'batch failed');
    }
  }
  return s;
}

async function settle(ctx: BirContext, b: TransmissionBatch, s: ResultSummary): Promise<void> {
  const now = ctx.now();
  const company = await ctx.db.company.findUnique({
    where: { id: b.companyId },
    select: { id: true, eisCertNumber: true, birEnvironment: true, sandboxOf: true },
  });
  if (!company) return;
  // The environment can have been switched after sending: ask where it was sent.
  const asked = { ...company, birEnvironment: b.environment };

  const later = (ms: number) =>
    ctx.db.transmissionBatch.update({
      where: { id: b.id },
      data: { nextInquiryAt: new Date(now.getTime() + ms), inquiries: { increment: 1 } },
    });

  let prepared;
  try {
    prepared = await ctx.clientFor(asked);
  } catch (e) {
    if (e instanceof BirError && e.kind === 'config') {
      await later(LONG_WAIT_MS);
      s.waiting++;
      return;
    }
    throw e;
  }
  if (!prepared) {
    await later(LONG_WAIT_MS);
    s.waiting++;
    return;
  }

  s.asked++;
  let answer;
  try {
    await ctx.pace(asked);
    answer = await prepared.client.inquire(b.submitId);
  } catch (e) {
    if (!(e instanceof BirError)) throw e;
    await later(INQUIRY_WAIT_MS[Math.min(b.inquiries, INQUIRY_WAIT_MS.length - 1)]!);
    s.waiting++;
    return;
  }

  const transmissions = await ctx.db.transmission.findMany({
    where: { batchId: b.id, status: 'sent' },
  });
  const eisDocs = await ctx.db.eisDocument.findMany({
    where: { id: { in: transmissions.map((t) => t.eisDocumentId) } },
  });
  const refOf = (e: (typeof eisDocs)[number]): EisRef => ({
    id: e.id,
    companyId: e.companyId,
    documentType: e.documentType,
    documentId: e.documentId,
    eisUniqueId: e.eisUniqueId,
    transClass: e.transClass,
    attempts: e.attempts,
  });

  if (answer.state === 'processing') {
    if (now.getTime() - b.submittedAt.getTime() > STUCK_AFTER_MS) {
      await raiseAlert(ctx.db, {
        companyId: b.companyId,
        type: 'bir_batch_stuck',
        severity: 'SEV2',
        message: 'BIR has not finished a batch after three days.',
        dedupeKey: `bir_batch_stuck:${b.id}`,
        detail: { batchId: b.id },
        now,
      });
    }
    await later(INQUIRY_WAIT_MS[Math.min(b.inquiries, INQUIRY_WAIT_MS.length - 1)]!);
    s.waiting++;
    return;
  }

  if (answer.state === 'unknown') {
    // BIR never got it: safe to send again, in a new batch, with the same unique IDs.
    await ctx.db.$transaction([
      ctx.db.transmissionBatch.update({
        where: { id: b.id },
        data: {
          status: 'failed',
          responseCode: answer.reason.slice(0, 20),
          nextInquiryAt: null,
          inquiries: { increment: 1 },
        },
      }),
      ctx.db.transmission.updateMany({
        where: { batchId: b.id, status: 'sent' },
        data: { status: 'unknown', resultCode: answer.reason.slice(0, 20), resultAt: now },
      }),
    ]);
    for (const e of eisDocs) {
      await markRetrying(ctx.db, refOf(e), now, 0);
      s.resend++;
    }
    return;
  }

  // Completed: settle each document by its unique ID.
  const byId = new Map<string, DocResult>(answer.documents.map((d) => [d.eisUniqueId, d]));
  for (const t of transmissions) {
    const e = eisDocs.find((x) => x.id === t.eisDocumentId);
    if (!e) continue;
    const doc = byId.get(e.eisUniqueId);
    if (!doc) {
      await ctx.db.transmission.update({
        where: { id: t.id },
        data: {
          status: 'unknown',
          resultCode: 'MISSING',
          resultMessage: 'Not in the result',
          resultAt: now,
        },
      });
      await markRetrying(ctx.db, refOf(e), now, 0);
      s.resend++;
      continue;
    }
    const action = classifyResultCode(doc.code);
    const base = {
      resultCode: doc.code.slice(0, 20),
      resultMessage: doc.description.slice(0, 500),
      resultAt: now,
    };
    if (action === 'success') {
      await ctx.db.transmission.update({
        where: { id: t.id },
        data: { ...base, status: 'accepted', birReference: b.birBatchReference },
      });
      await markRegistered(ctx.db, refOf(e), b.birBatchReference, now);
      s.registered++;
    } else if (action === 'duplicate') {
      await ctx.db.transmission.update({
        where: { id: t.id },
        data: { ...base, status: 'duplicate' },
      });
      await settleDuplicate(ctx, e, b, s);
    } else {
      await ctx.db.transmission.update({
        where: { id: t.id },
        data: { ...base, status: 'rejected' },
      });
      await markFailed(
        ctx.db,
        refOf(e),
        {
          code: doc.code,
          message:
            doc.code === 'ERR006'
              ? 'BIR rejected a document (ERR006): its ID carries another certificate number. Correct the number under Settings → Company, then cancel the document and issue it again.'
              : action === 'fix_and_retry'
                ? `BIR rejected a document (${doc.code}). A setting or key needs fixing, then send it again.`
                : `BIR rejected a document (${doc.code}). Support needs to look at it.`,
          severity: action === 'fix_and_retry' ? 'SEV3' : 'SEV2',
          alertType: action === 'fix_and_retry' ? 'bir_setup_problem' : 'bir_rejected',
        },
        now,
      );
      s.rejected++;
    }
  }
  await ctx.db.transmissionBatch.update({
    where: { id: b.id },
    data: { status: 'resolved', nextInquiryAt: null, inquiries: { increment: 1 } },
  });
}

/**
 * SYN003: BIR already has this unique ID. If an earlier batch of ours was registered, it is done.
 * Otherwise BIR holds it from a batch whose answer we never saw: mark it received and tell a
 * person, rather than guessing.
 */
async function settleDuplicate(
  ctx: BirContext,
  e: {
    id: string;
    companyId: string;
    documentType: 'invoice' | 'memo';
    documentId: string;
    eisUniqueId: string;
    transClass: string;
    attempts: number;
  },
  current: TransmissionBatch,
  s: ResultSummary,
): Promise<void> {
  const now = ctx.now();
  const ref: EisRef = { ...e };
  const earlier = await ctx.db.transmission.findFirst({
    where: { eisDocumentId: e.id, status: 'accepted' },
  });
  if (earlier) {
    await markRegistered(ctx.db, ref, earlier.birReference, now);
    s.registered++;
    return;
  }
  // The earlier try's result was not seen; its batch may still resolve. Keep the document as
  // received, ask a person to confirm in BIR's portal.
  await ctx.db.eisDocument.updateMany({
    where: { id: e.id, status: { notIn: ['registered'] } },
    data: { status: 'received', nextAttemptAt: null },
  });
  await raiseAlert(ctx.db, {
    companyId: e.companyId,
    type: 'bir_duplicate',
    severity: 'SEV3',
    message:
      'BIR says it already has a document that EIRS has no accepted result for. Confirm it in the BIR portal.',
    dedupeKey: `bir_duplicate:${e.id}`,
    detail: { eisDocumentId: e.id, batchId: current.id },
    now,
  });
}
