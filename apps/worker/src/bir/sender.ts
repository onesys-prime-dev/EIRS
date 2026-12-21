/**
 * bir-send (every 10 seconds): takes the e-documents that are due, checks each is unchanged,
 * and sends them to BIR in batches of up to 100 (system-design §8.2).
 *
 * The submit ID is made and stored before the call. If the reply is lost, the batch is left for
 * the result job to ask about; nothing is sent twice unless BIR says it never arrived.
 */
import {
  buildEDocument,
  BirError,
  MAX_DOCS_PER_SUBMIT,
  MAX_LINES_PER_DOC,
} from '@eirs/bir-adapter';
import { Prisma, type EisDocument } from '@eirs/db';
import { uuidv7 } from '@eirs/shared';
import { logger } from '../logger.js';
import { raiseAlert, resolveAlerts } from './alerts.js';
import { sha256, type BirContext } from './context.js';
import { loadEDocument } from './documents.js';
import { LEASE_MS, markFailed, markRetrying, type EisRef } from './transitions.js';

/** First question about a batch comes after this. BIR says "within the next business day". */
export const FIRST_INQUIRY_MS = 15_000;

export interface SendResult {
  claimed: number;
  sent: number;
  held: number;
  retrying: number;
  failed: number;
}

const HOLD_ALERT = 'bir_not_ready';

function ref(e: EisDocument): EisRef {
  return {
    id: e.id,
    companyId: e.companyId,
    documentType: e.documentType,
    documentId: e.documentId,
    eisUniqueId: e.eisUniqueId,
    transClass: e.transClass,
    attempts: e.attempts,
  };
}

/** Claimed documents a crashed run left behind go back in the queue. */
async function recoverStuck(ctx: BirContext): Promise<void> {
  const now = ctx.now();
  const stuck = await ctx.db.eisDocument.findMany({
    where: { status: 'sending', nextAttemptAt: { lt: now } },
    select: { id: true },
    take: 500,
  });
  for (const s of stuck) {
    // Only when no batch is waiting for its result: that one decides.
    const open = await ctx.db.transmission.count({
      where: { eisDocumentId: s.id, status: 'sent' },
    });
    if (open === 0) {
      await ctx.db.eisDocument.updateMany({
        where: { id: s.id, status: 'sending' },
        data: { status: 'retrying', nextAttemptAt: now },
      });
    }
  }
}

export async function runSend(ctx: BirContext): Promise<SendResult> {
  const result: SendResult = { claimed: 0, sent: 0, held: 0, retrying: 0, failed: 0 };
  const now = ctx.now();
  await recoverStuck(ctx);

  const due = await ctx.db.eisDocument.groupBy({
    by: ['companyId'],
    where: {
      status: { in: ['pending', 'retrying'] },
      OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
    },
  });
  for (const { companyId } of due) {
    try {
      await sendForCompany(ctx, companyId, result);
    } catch (e) {
      // One company's trouble never stops the others.
      logger.error({ job: 'bir-send', companyId, err: (e as Error).message }, 'company failed');
    }
  }
  return result;
}

async function sendForCompany(ctx: BirContext, companyId: string, r: SendResult): Promise<void> {
  const now = ctx.now();
  const company = await ctx.db.company.findUnique({
    where: { id: companyId },
    select: { id: true, eisCertNumber: true, birEnvironment: true, sandboxOf: true },
  });
  if (!company) return;

  // Things only a person can fix: keep the documents waiting, say so once.
  const hold = async (message: string, key: string) => {
    r.held++;
    await raiseAlert(ctx.db, {
      companyId,
      type: HOLD_ALERT,
      severity: 'SEV3',
      message,
      dedupeKey: `${HOLD_ALERT}:${key}`,
      now,
    });
  };

  let prepared;
  try {
    prepared = await ctx.clientFor(company);
  } catch (e) {
    if (e instanceof BirError && e.kind === 'config') {
      await hold(e.message, `${company.birEnvironment}:${e.message.slice(0, 60)}`);
      return;
    }
    throw e;
  }
  if (!prepared) {
    await hold(
      `No BIR credential is saved for the ${company.birEnvironment} environment`,
      `cred:${company.birEnvironment}`,
    );
    return;
  }
  await resolveAlerts(ctx.db, companyId, HOLD_ALERT, now);

  if (!(await ctx.clockOk())) {
    r.held++;
    await raiseAlert(ctx.db, {
      companyId,
      type: 'clock_off',
      severity: 'SEV2',
      message: "This server's clock is more than 8 minutes off network time; sending is paused.",
      dedupeKey: `clock_off:${now.toISOString().slice(0, 13)}`,
      now,
    });
    return;
  }

  // 1. Claim: lock the rows, skip cancelled invoices and memos, mark the rest as sending.
  const docs = await ctx.db.$transaction(async (tx) => {
    const ids = await tx.$queryRaw<{ id: string }[]>`
      SELECT e.id FROM eis_documents e
      WHERE e.company_id = ${companyId} AND e.status IN ('pending', 'retrying')
        AND (e.next_attempt_at IS NULL OR e.next_attempt_at <= ${now})
      ORDER BY e.created_at
      LIMIT ${MAX_DOCS_PER_SUBMIT}
      FOR UPDATE SKIP LOCKED`;
    if (ids.length === 0) return [];
    const rows = await tx.eisDocument.findMany({ where: { id: { in: ids.map((i) => i.id) } } });
    // The same lock cancelling takes, so an invoice is never cancelled and sent at once.
    const invoiceIds = rows.filter((x) => x.documentType === 'invoice').map((x) => x.documentId);
    const memoIds = rows.filter((x) => x.documentType === 'memo').map((x) => x.documentId);
    const cancelled = new Set<string>();
    if (invoiceIds.length > 0) {
      const inv = await tx.$queryRaw<{ id: string; status: string }[]>`
        SELECT id, status FROM invoices WHERE id IN (${Prisma.join(invoiceIds)}) FOR UPDATE`;
      inv.filter((i) => i.status === 'cancelled').forEach((i) => cancelled.add(i.id));
    }
    if (memoIds.length > 0) {
      const memo = await tx.$queryRaw<{ id: string; status: string }[]>`
        SELECT id, status FROM memos WHERE id IN (${Prisma.join(memoIds)}) FOR UPDATE`;
      memo.filter((i) => i.status === 'cancelled').forEach((i) => cancelled.add(i.id));
    }
    const go = rows.filter((x) => !cancelled.has(x.documentId));
    if (go.length === 0) return [];
    await tx.eisDocument.updateMany({
      where: { id: { in: go.map((x) => x.id) } },
      data: { status: 'sending', nextAttemptAt: new Date(now.getTime() + LEASE_MS) },
    });
    return go;
  });
  if (docs.length === 0) return;
  r.claimed += docs.length;

  // 2. Check each is unchanged and build what is sent.
  const ready: Array<{ eis: EisDocument; payload: unknown }> = [];
  for (const eis of docs) {
    const attempts = eis.attempts + 1;
    const loaded = await loadEDocument(ctx.db, ctx.ring, eis);
    const e = { ...ref(eis), attempts };
    if (!loaded.ok) {
      r.failed++;
      await ctx.db.eisDocument.update({ where: { id: eis.id }, data: { attempts } });
      await markFailed(
        ctx.db,
        e,
        loaded.reason === 'changed'
          ? {
              code: 'CONTENT_CHANGED',
              message: 'An issued document no longer matches its fingerprint. It was not sent.',
              severity: 'SEV1',
              alertType: 'content_changed',
            }
          : {
              code: loaded.reason.toUpperCase(),
              message: `A document could not be sent: ${loaded.detail}.`,
              severity: 'SEV2',
              alertType: 'document_unsendable',
            },
        now,
      );
      continue;
    }
    if (loaded.input.lines.length > MAX_LINES_PER_DOC || loaded.input.lines.length === 0) {
      r.failed++;
      await ctx.db.eisDocument.update({ where: { id: eis.id }, data: { attempts } });
      await markFailed(
        ctx.db,
        e,
        {
          code: 'LINES',
          message: `A document has ${loaded.input.lines.length} lines; BIR takes 1 to ${MAX_LINES_PER_DOC}.`,
          severity: 'SEV2',
          alertType: 'document_unsendable',
        },
        now,
      );
      continue;
    }
    ready.push({ eis, payload: buildEDocument(loaded.input) });
  }
  if (ready.length === 0) return;

  // 3. Store the batch and its rows BEFORE the call.
  const { client } = prepared;
  const submitId = client.newSubmitId();
  const batchId = uuidv7();
  const payloads = ready.map((x) => x.payload);
  await ctx.db.$transaction(async (tx) => {
    await tx.transmissionBatch.create({
      data: {
        id: batchId,
        companyId,
        environment: company.birEnvironment,
        submitId,
        docCount: ready.length,
        requestSha256: sha256(JSON.stringify(payloads)),
        submittedAt: now,
        nextInquiryAt: new Date(now.getTime() + FIRST_INQUIRY_MS),
      },
    });
    await tx.transmission.createMany({
      data: ready.map((x) => ({
        id: uuidv7(),
        companyId,
        eisDocumentId: x.eis.id,
        batchId,
        attemptNo: x.eis.attempts + 1,
        payloadSha256: sha256(JSON.stringify(x.payload)),
        sentAt: now,
      })),
    });
    await tx.eisDocument.updateMany({
      where: { id: { in: ready.map((x) => x.eis.id) } },
      data: { attempts: { increment: 1 } },
    });
  });

  // 4. The call.
  try {
    await ctx.pace(company);
    const receipt = await client.submit(submitId, payloads);
    await ctx.db.transmissionBatch.update({
      where: { submitId },
      data: { birBatchReference: receipt.ackId.slice(0, 100), httpStatus: 200 },
    });
    await ctx.db.eisDocument.updateMany({
      where: { id: { in: ready.map((x) => x.eis.id) }, status: 'sending' },
      data: { status: 'received', receivedAt: now, nextAttemptAt: null },
    });
    r.sent += ready.length;
  } catch (e) {
    if (!(e instanceof BirError)) throw e;
    await handleSubmitError(
      ctx,
      e,
      submitId,
      ready.map((x) => ref(x.eis)),
      r,
    );
  }
}

async function handleSubmitError(
  ctx: BirContext,
  e: BirError,
  submitId: string,
  docs: EisRef[],
  r: SendResult,
): Promise<void> {
  const now = ctx.now();
  const action = e.action;
  // The reply may have been lost after BIR took the batch, or BIR has the submit ID already
  // (E14): ask, do not resend.
  if (e.replyLost || action === 'duplicate') {
    await ctx.db.transmissionBatch.update({
      where: { submitId },
      data: { nextInquiryAt: new Date(now.getTime() + FIRST_INQUIRY_MS) },
    });
    // Documents stay `sending` with a long lease; the result job decides.
    await ctx.db.eisDocument.updateMany({
      where: { id: { in: docs.map((d) => d.id) }, status: 'sending' },
      data: { nextAttemptAt: new Date(now.getTime() + 24 * 3600_000) },
    });
    r.sent += docs.length;
    return;
  }
  const batch = await ctx.db.transmissionBatch.findUniqueOrThrow({
    where: { submitId },
    select: { id: true },
  });
  await ctx.db.transmissionBatch.update({
    where: { submitId },
    data: {
      status: 'failed',
      httpStatus: e.httpStatus ?? null,
      responseCode: e.code ?? e.kind,
      nextInquiryAt: null,
    },
  });
  await ctx.db.transmission.updateMany({
    where: { batchId: batch.id, eisDocumentId: { in: docs.map((d) => d.id) }, status: 'sent' },
    data: {
      status: 'error',
      // NOT_SENT or an E-code says BIR took nothing, so the document may still be cancelled.
      resultCode: e.notSent ? 'NOT_SENT' : (e.code ?? e.kind),
      resultMessage: e.message.slice(0, 500),
      resultAt: now,
    },
  });
  for (const d of docs) {
    const doc = { ...d, attempts: d.attempts + 1 };
    if (action === 'retry') {
      r.retrying++;
      await markRetrying(ctx.db, doc, now);
    } else {
      r.failed++;
      await markFailed(
        ctx.db,
        doc,
        {
          code: e.code ?? e.kind,
          message:
            action === 'fix_and_retry'
              ? `BIR refused the request (${e.code ?? e.kind}). A setting or key needs fixing, then send again.`
              : `BIR refused the request (${e.code ?? e.kind}). Support needs to look at it.`,
          severity: action === 'fix_and_retry' ? 'SEV3' : 'SEV2',
          alertType: action === 'fix_and_retry' ? 'bir_setup_problem' : 'bir_rejected',
        },
        now,
      );
    }
  }
}
