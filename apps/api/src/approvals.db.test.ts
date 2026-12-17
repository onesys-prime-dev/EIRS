/**
 * Second approval through the real API against DB_TEST_NAME: held BIR keys, environment switches
 * and credit memos; the person who asked cannot approve; secrets stay out of the list.
 * All data is made up.
 */
import { generateKeyPairSync } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type Client,
  fresh,
  makeCompany,
  makeUser,
  PASSWORD,
  prisma,
  signIn,
  startApp,
  stopApp,
  type TestCompany,
  type TestUser,
} from './testing/harness.js';

const key = generateKeyPairSync('rsa', { modulusLength: 2048 });
const SECRET_KEY = 'application-secret-key-for-approval-tests';
const credential = (over: object = {}) => ({
  environment: 'certification',
  applicationId: 'app-1',
  userId: 'user1',
  appKey: SECRET_KEY,
  password: 'bir-password-made-up-2',
  signingPrivateKey: key.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  birPublicKey: key.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  eisKeyId: 'eis-key-9',
  ...over,
});

let A: TestCompany;
let u1: TestUser;
let u2: TestUser;
let uAcc: TestUser;
let productId: string;
let admin1: Client;
let admin2: Client;
let accountant: Client;
let outsider: Client;
let invoiceId: string;

const code = (r: { body: Record<string, unknown> }) =>
  (r.body.error as { code?: string } | undefined)?.code;
const stepUp = async (c: Client, u: TestUser) => {
  const r = await c.req('POST', '/api/auth/step-up', { password: PASSWORD, code: await fresh(u) });
  expect(r.status).toBe(204);
};
async function ok(c: Client, method: string, path: string, body?: unknown) {
  const r = await c.req(method, path, body);
  expect(r.body.error).toBeUndefined();
  return r.body;
}
const list = async (c: Client) =>
  (await ok(c, 'GET', '/api/approvals')) as {
    required: boolean;
    items: { id: string; kind: string; status: string; canApprove: boolean; mine: boolean }[];
  };
const approve = async (c: Client, u: TestUser, id: string) => {
  await stepUp(c, u);
  return c.req('POST', `/api/approvals/${id}/approve`);
};

beforeAll(async () => {
  await startApp();
  A = await makeCompany('approval-A');
  await prisma.company.update({
    where: { id: A.id },
    data: { eisCertNumber: '00000002', acknowledgementCertNo: 'AC-TEST-2' },
  });
  u1 = await makeUser('appr-admin1', [{ companyId: A.id, role: 'client_admin' }]);
  u2 = await makeUser('appr-admin2', [{ companyId: A.id, role: 'client_admin' }]);
  uAcc = await makeUser('appr-acct', [{ companyId: A.id, role: 'accountant' }]);
  const B = await makeCompany('approval-B');
  const uOut = await makeUser('appr-out', [{ companyId: B.id, role: 'client_admin' }]);
  admin1 = await signIn(u1, A.id);
  admin2 = await signIn(u2, A.id);
  accountant = await signIn(uAcc, A.id);
  outsider = await signIn(uOut, B.id);

  await ok(admin1, 'POST', '/api/series', {
    branchId: A.branchId,
    docType: 'CREDIT_MEMO',
    prefix: 'CM-',
    padding: 6,
    startNumber: 1,
  });
  productId = (
    await ok(admin1, 'POST', '/api/products', {
      code: 'AP-1',
      description: 'Approval item',
      unit: 'pc',
      unitPrice: '50.00',
      priceIncludesVat: true,
      taxType: 'VATABLE',
      discountFlags: [],
    })
  ).id as string;
});
afterAll(stopApp);

/** An issued invoice waits for BIR, which stops an environment switch, so it is made late. */
async function makeInvoice(): Promise<void> {
  const d = await ok(admin1, 'POST', '/api/drafts', {
    branchId: A.branchId,
    lines: [{ productId, qty: '3' }],
  });
  invoiceId = (await ok(admin1, 'POST', `/api/drafts/${d.id as string}/issue`, {}))
    .invoiceId as string;
}

describe('turning it on', () => {
  it('needs a fresh step-up and two people who can approve', async () => {
    expect(code(await admin1.req('POST', '/api/approvals/setting', { required: true }))).toBe(
      'AUTH_STEP_UP_REQUIRED',
    );
    // A company with one administrator would lock itself out.
    const C = await makeCompany('approval-C');
    const uc = await makeUser('appr-solo', [{ companyId: C.id, role: 'client_admin' }]);
    const solo = await signIn(uc, C.id);
    await stepUp(solo, uc);
    expect(code(await solo.req('POST', '/api/approvals/setting', { required: true }))).toBe(
      'VALIDATION_FAILED',
    );
    await stepUp(admin1, u1);
    const r = await admin1.req('POST', '/api/approvals/setting', { required: true });
    expect(r.status).toBe(200);
    expect((await list(admin1)).required).toBe(true);
  });
});

describe('holding changes', () => {
  let credId: string;

  it('holds BIR keys: nothing is saved, and the list shows no secret', async () => {
    await stepUp(admin1, u1);
    const r = await admin1.req('PUT', '/api/bir/credentials', credential());
    expect(r.status).toBe(200);
    expect(r.body.pending).toBe(true);
    credId = r.body.approvalId as string;
    expect(await prisma.birCredential.count({ where: { companyId: A.id } })).toBe(0);

    const row = await prisma.pendingChange.findUniqueOrThrow({ where: { id: credId } });
    expect(Buffer.from(row.payloadEnc).includes(Buffer.from(SECRET_KEY))).toBe(false);
    expect(row.summary).not.toContain(SECRET_KEY);
    const text = JSON.stringify(await list(admin2));
    expect(text).not.toContain(SECRET_KEY);
    expect(text).not.toContain('bir-password-made-up-2');
  });

  it('does not let the person who asked approve', async () => {
    const mine = (await list(admin1)).items.find((i) => i.id === credId)!;
    expect(mine.mine).toBe(true);
    expect(mine.canApprove).toBe(false);
    expect(code(await approve(admin1, u1, credId))).toBe('PERMISSION_DENIED');
    // The database refuses it as well.
    await expect(
      prisma.pendingChange.update({
        where: { id: credId },
        data: { status: 'approved', decidedBy: u1.id, decidedAt: new Date() },
      }),
    ).rejects.toThrow(/cannot approve/);
  });

  it('does not let someone without the right approve, or another company see it', async () => {
    expect(code(await approve(accountant, uAcc, credId))).toBe('PERMISSION_DENIED');
    expect(code(await outsider.req('POST', `/api/approvals/${credId}/approve`))).toBeDefined();
    expect((await list(outsider)).items).toHaveLength(0);
  });

  it('asks the second person for a fresh step-up, then saves the keys', async () => {
    expect(code(await admin2.req('POST', `/api/approvals/${credId}/approve`))).toBe(
      'AUTH_STEP_UP_REQUIRED',
    );
    const r = await approve(admin2, u2, credId);
    expect(r.status).toBe(200);
    const saved = await prisma.birCredential.findFirstOrThrow({ where: { companyId: A.id } });
    expect(saved.createdBy).toBe(u1.id);
    expect(code(await approve(admin2, u2, credId))).toBe('CONFLICT');
    expect(
      await prisma.auditLog.count({
        where: { companyId: A.id, action: { in: ['approval.requested', 'approval.approved'] } },
      }),
    ).toBeGreaterThanOrEqual(2);
  });

  it('holds an environment switch until it is approved', async () => {
    await stepUp(admin1, u1);
    const r = await admin1.req('POST', '/api/bir/environment', { environment: 'certification' });
    expect(r.body.pending).toBe(true);
    expect((await prisma.company.findUniqueOrThrow({ where: { id: A.id } })).birEnvironment).toBe(
      'fake',
    );
    expect((await approve(admin2, u2, r.body.approvalId as string)).status).toBe(200);
    expect((await prisma.company.findUniqueOrThrow({ where: { id: A.id } })).birEnvironment).toBe(
      'certification',
    );
  });

  it('holds a credit memo and issues it on approval', async () => {
    await makeInvoice();
    const r = await accountant.req('POST', `/api/invoices/${invoiceId}/memos`, {
      reasonCode: 'RETURN',
      reason: 'Made-up return',
      lines: [{ lineNo: 1, qty: '1' }],
    });
    expect(r.body.pending).toBe(true);
    expect(await prisma.memo.count({ where: { companyId: A.id } })).toBe(0);
    // Not issued through a request that could never work.
    const bad = await accountant.req('POST', `/api/invoices/${invoiceId}/memos`, {
      reasonCode: 'RETURN',
      reason: 'Too many',
      lines: [{ lineNo: 1, qty: '99' }],
    });
    expect(bad.body.pending).toBeUndefined();
    expect(bad.status).toBeGreaterThanOrEqual(400);
    // A teller cannot approve a memo; an administrator can.
    expect(code(await approve(accountant, uAcc, r.body.approvalId as string))).toBe(
      'PERMISSION_DENIED',
    );
    expect((await approve(admin1, u1, r.body.approvalId as string)).status).toBe(200);
    expect(await prisma.memo.count({ where: { companyId: A.id } })).toBe(1);
  });

  it('lets the requester withdraw and an approver reject, and neither can be approved later', async () => {
    const a = await accountant.req('POST', `/api/invoices/${invoiceId}/memos`, {
      reasonCode: 'RETURN',
      reason: 'Made-up return 2',
      lines: [{ lineNo: 1, qty: '1' }],
    });
    expect(
      (await accountant.req('POST', `/api/approvals/${a.body.approvalId as string}/reject`, {}))
        .status,
    ).toBe(204);
    expect(code(await approve(admin2, u2, a.body.approvalId as string))).toBe('CONFLICT');

    const b = await accountant.req('POST', `/api/invoices/${invoiceId}/memos`, {
      reasonCode: 'RETURN',
      reason: 'Made-up return 3',
      lines: [{ lineNo: 1, qty: '1' }],
    });
    expect(
      (
        await admin2.req('POST', `/api/approvals/${b.body.approvalId as string}/reject`, {
          note: 'No',
        })
      ).status,
    ).toBe(204);
    const item = (await list(admin1)).items.find((i) => i.id === b.body.approvalId)!;
    expect(item.status).toBe('rejected');
    expect(await prisma.memo.count({ where: { companyId: A.id } })).toBe(1);
  });

  it('shows a failed approval as failed, and a decided one cannot change again', async () => {
    // The invoice is cancelled after the request, so issuing fails on approval.
    const r = await accountant.req('POST', `/api/invoices/${invoiceId}/memos`, {
      reasonCode: 'RETURN',
      reason: 'Made-up return 4',
      lines: [{ lineNo: 1, qty: '1' }],
    });
    const id = r.body.approvalId as string;
    await prisma.$executeRaw`UPDATE invoices SET status = 'cancelled', status_changed_at = NOW(3) WHERE id = ${invoiceId}`;
    const res = await approve(admin2, u2, id);
    expect(res.status).toBeGreaterThanOrEqual(400);
    const item = (await list(admin1)).items.find((i) => i.id === id)!;
    expect(item.status).toBe('failed');
    await expect(
      prisma.pendingChange.update({ where: { id }, data: { status: 'pending' } }),
    ).rejects.toThrow(/stays decided/);
  });
});

describe('turning it off', () => {
  it('is held too, and works once the second person approves', async () => {
    await stepUp(admin1, u1);
    const r = await admin1.req('POST', '/api/approvals/setting', { required: false });
    expect(r.body.pending).toBe(true);
    expect((await list(admin1)).required).toBe(true);
    expect((await approve(admin2, u2, r.body.approvalId as string)).status).toBe(200);
    expect((await list(admin1)).required).toBe(false);
    // Back to direct saving.
    await stepUp(admin1, u1);
    const direct = await admin1.req('PUT', '/api/bir/credentials', credential({ eisKeyId: 'k2' }));
    expect(direct.body.pending).toBeUndefined();
    expect(direct.body.version).toBe(2);
  });
});
