/**
 * A document issued with a wrong EIS certificate number can never be accepted by BIR (the number
 * is inside its unique ID), so it can be cancelled and issued again. Anything BIR has, or may
 * have, still cannot be cancelled. All data is made up.
 */
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidv7 } from '@eirs/shared';
import {
  type Client,
  makeCompany,
  makeUser,
  prisma,
  signIn,
  startApp,
  stopApp,
  type TestCompany,
} from './testing/harness.js';

const WRONG = '99990000';
const RIGHT = '00000001';
let A: TestCompany;
let admin: Client;
let productId: string;

const code = (r: { body: Record<string, unknown> }) =>
  (r.body.error as { code?: string } | undefined)?.code;
const setCert = (n: string) =>
  prisma.company.update({ where: { id: A.id }, data: { eisCertNumber: n } });

async function issue(cert = WRONG): Promise<string> {
  await setCert(cert);
  const d = await admin.req('POST', '/api/drafts', {
    branchId: A.branchId,
    lines: [{ productId, qty: '2' }],
  });
  const r = await admin.req('POST', `/api/drafts/${String(d.body.id)}/issue`, {});
  expect(r.body.error).toBeUndefined();
  return r.body.invoiceId as string;
}

/** What the worker leaves behind: the e-document's state, and one attempt with that outcome. */
async function sent(
  documentId: string,
  status: 'retrying' | 'failed_needs_action' | 'received' | 'registered',
  outcome: 'rejected' | 'error' | 'sent' | 'accepted' | 'unknown',
) {
  const doc = await prisma.eisDocument.findFirstOrThrow({ where: { documentId } });
  await prisma.eisDocument.update({ where: { id: doc.id }, data: { status, attempts: 1 } });
  const batchId = uuidv7();
  await prisma.transmissionBatch.create({
    data: {
      id: batchId,
      companyId: A.id,
      environment: 'fake',
      submitId: `CAN${randomBytes(8).toString('hex')}`,
      docCount: 1,
      requestSha256: randomBytes(32),
      submittedAt: new Date(),
      nextInquiryAt: new Date('2100-01-01T00:00:00Z'),
    },
  });
  await prisma.transmission.create({
    data: {
      id: uuidv7(),
      companyId: A.id,
      eisDocumentId: doc.id,
      batchId,
      attemptNo: 1,
      payloadSha256: randomBytes(32),
      status: outcome,
      sentAt: new Date(),
    },
  });
}

const cancel = (id: string, kind: 'invoices' | 'memos' = 'invoices') =>
  admin.req('POST', `/api/${kind}/${id}/cancel`, { reason: 'Issued with a wrong number' });

beforeAll(async () => {
  await startApp();
  A = await makeCompany('cancel-A');
  const u = await makeUser('cancel-admin', [{ companyId: A.id, role: 'client_admin' }]);
  admin = await signIn(u, A.id);
  await admin.req('POST', '/api/series', {
    branchId: A.branchId,
    docType: 'CREDIT_MEMO',
    prefix: 'CM-',
    padding: 6,
    startNumber: 1,
  });
  const p = await admin.req('POST', '/api/products', {
    code: 'CAN-1',
    description: 'Cancel test item',
    unit: 'pc',
    unitPrice: '112',
    priceIncludesVat: true,
    taxType: 'VATABLE',
    discountFlags: [],
  });
  productId = p.body.id as string;
}, 60_000);

afterAll(stopApp);

describe('cancelling a document BIR refused (D-004)', () => {
  it('works once the certificate number is corrected', async () => {
    for (const [status, outcome] of [
      ['failed_needs_action', 'rejected'],
      ['failed_needs_action', 'error'],
      ['retrying', 'rejected'],
    ] as const) {
      const id = await issue();
      await sent(id, status, outcome);
      // While the number is still the wrong one, nothing changes.
      expect(code(await cancel(id)), `${status} before`).toBe('CANCEL_NOT_ALLOWED');
      const doc = await prisma.eisDocument.findFirstOrThrow({ where: { documentId: id } });
      await prisma.alert.create({
        data: {
          id: uuidv7(),
          companyId: A.id,
          type: 'bir_rejected',
          severity: 'SEV2',
          message: 'BIR rejected a document (ERR006).',
          dedupeKey: `bir_rejected:${doc.id}:1`,
          createdAt: new Date(),
        },
      });
      await setCert(RIGHT);
      expect((await cancel(id)).status, `${status}/${outcome}`).toBe(200);
      // D-005: nothing is left open about a cancelled document.
      const alert = await prisma.alert.findFirstOrThrow({
        where: { dedupeKey: `bir_rejected:${doc.id}:1` },
      });
      expect(alert.resolvedAt).not.toBeNull();
    }
  });

  it('is still refused when BIR has the document, or may have it', async () => {
    for (const [status, outcome] of [
      ['received', 'sent'],
      ['registered', 'accepted'],
      ['failed_needs_action', 'unknown'],
      ['failed_needs_action', 'sent'],
    ] as const) {
      const id = await issue();
      await sent(id, status, outcome);
      await setCert(RIGHT);
      expect(code(await cancel(id)), `${status}/${outcome}`).toBe('CANCEL_NOT_ALLOWED');
    }
  });

  it('is still refused for a rejected document with the right number', async () => {
    const id = await issue(RIGHT);
    await sent(id, 'failed_needs_action', 'rejected');
    expect(code(await cancel(id))).toBe('CANCEL_NOT_ALLOWED');
  });

  it('works the same way for a credit memo', async () => {
    const id = await issue(RIGHT);
    await setCert(WRONG);
    const memo = await admin.req('POST', `/api/invoices/${id}/memos`, {
      reasonCode: 'RETURN',
      reason: 'Returned one',
      lines: [{ lineNo: 1, qty: '1' }],
    });
    expect(memo.body.error).toBeUndefined();
    const memoId = (memo.body.memoId ?? memo.body.id) as string;
    await sent(memoId, 'failed_needs_action', 'rejected');
    expect(code(await cancel(memoId, 'memos'))).toBe('CANCEL_NOT_ALLOWED');
    await setCert(RIGHT);
    expect((await cancel(memoId, 'memos')).status).toBe(200);
  });
});
