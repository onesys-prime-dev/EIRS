/**
 * field-key-rotate (run by hand after a new field key is made active; docs/key-rotation.md):
 * re-encrypts stored values with the active key (SEC-KM-2). Values on issued documents are locked
 * by the database, so their key version must stay in the ring; the job counts them.
 */
import { decryptField, encryptField, fieldKeyVersion, type KeyRing } from '@eirs/crypto';
import { appendAudit, type PrismaClient } from '@eirs/db';

const PAGE = 500;

export interface RotationResult {
  activeVersion: number;
  /** Values re-encrypted, by table. */
  rotated: Record<string, number>;
  /** Locked values still on an older key, by that key's version: keep those keys. */
  lockedByVersion: Record<string, number>;
}

type Bytes = Uint8Array<ArrayBuffer>;

export async function runFieldKeyRotate(db: PrismaClient, ring: KeyRing): Promise<RotationResult> {
  const rotated: Record<string, number> = {};
  const lockedByVersion: Record<string, number> = {};

  /** The value under the active key, or null when it already is. */
  const reseal = (
    value: Bytes,
    companyId: string,
    table: string,
    column: string,
    rowId: string,
  ) => {
    if (fieldKeyVersion(value) === ring.active) return null;
    const ctx = { companyId, table, column, rowId };
    return encryptField(ring, decryptField(ring, value, ctx), ctx);
  };
  const count = (table: string, n: number) => {
    rotated[table] = (rotated[table] ?? 0) + n;
  };
  const lock = (value: Bytes | null) => {
    if (!value) return;
    const version = fieldKeyVersion(value);
    if (version !== ring.active) lockedByVersion[version] = (lockedByVersion[version] ?? 0) + 1;
  };

  /** Walks a table in ID order. */
  async function each<T extends { id: string }>(
    load: (after: string) => Promise<T[]>,
    handle: (row: T) => Promise<void> | void,
  ) {
    let after = '';
    for (;;) {
      const rows = await load(after);
      for (const row of rows) await handle(row);
      if (rows.length < PAGE) return;
      after = rows.at(-1)!.id;
    }
  }
  const page = (after: string) => ({
    where: { id: { gt: after } },
    orderBy: { id: 'asc' as const },
    take: PAGE,
  });

  // Each update names the old value, so a change made meanwhile is never overwritten.
  await each(
    (after) => db.user.findMany(page(after)),
    async (u) => {
      if (!u.mfaSecret) return;
      const next = reseal(u.mfaSecret, 'platform', 'users', 'mfa_secret', u.id);
      if (!next) return;
      const r = await db.user.updateMany({
        where: { id: u.id, mfaSecret: u.mfaSecret },
        data: { mfaSecret: next },
      });
      count('users', r.count);
    },
  );
  await each(
    (after) => db.customer.findMany(page(after)),
    async (c) => {
      if (!c.tinEnc) return;
      const next = reseal(c.tinEnc, c.companyId, 'customers', 'tin', c.id);
      if (!next) return;
      const r = await db.customer.updateMany({
        where: { id: c.id, tinEnc: c.tinEnc },
        data: { tinEnc: next },
      });
      count('customers', r.count);
    },
  );
  await each(
    (after) => db.invoiceDraft.findMany(page(after)),
    async (d) => {
      if (!d.buyerTinEnc) return;
      const next = reseal(d.buyerTinEnc, d.companyId, 'invoice_drafts', 'buyer_tin', d.id);
      if (!next) return;
      const r = await db.invoiceDraft.updateMany({
        where: { id: d.id, buyerTinEnc: d.buyerTinEnc },
        data: { buyerTinEnc: next },
      });
      count('invoice_drafts', r.count);
    },
  );
  // Draft claims may only be added and removed, so a claim is replaced under the same ID.
  await each(
    (after) => db.invoiceDraftClaim.findMany(page(after)),
    async (claim) => {
      const sealed = (value: Bytes, column: string) =>
        reseal(value, claim.companyId, 'invoice_draft_claims', column, claim.id);
      const idNumberEnc = sealed(claim.idNumberEnc, 'id_number');
      const holderNameEnc = sealed(claim.holderNameEnc, 'holder_name');
      const childNameEnc = claim.childNameEnc ? sealed(claim.childNameEnc, 'child_name') : null;
      if (!idNumberEnc && !holderNameEnc && !childNameEnc) return;
      await db.$transaction(async (tx) => {
        const gone = await tx.invoiceDraftClaim.deleteMany({ where: { id: claim.id } });
        if (gone.count !== 1) return; // the draft was saved again meanwhile
        await tx.invoiceDraftClaim.create({
          data: {
            ...claim,
            lineNos: claim.lineNos as number[],
            idNumberEnc: idNumberEnc ?? claim.idNumberEnc,
            holderNameEnc: holderNameEnc ?? claim.holderNameEnc,
            childNameEnc: childNameEnc ?? claim.childNameEnc,
          },
        });
        count('invoice_draft_claims', 1);
      });
    },
  );
  await each(
    (after) => db.webhook.findMany(page(after)),
    async (w) => {
      const next = reseal(w.secretEnc, w.companyId, 'webhooks', 'secret', w.id);
      if (!next) return;
      const r = await db.webhook.updateMany({
        where: { id: w.id, secretEnc: w.secretEnc },
        data: { secretEnc: next },
      });
      count('webhooks', r.count);
    },
  );

  await each(
    (after) => db.invoice.findMany({ ...page(after), select: { id: true, buyerTinEnc: true } }),
    (i) => lock(i.buyerTinEnc),
  );
  await each(
    (after) =>
      db.invoiceDiscountClaim.findMany({
        ...page(after),
        select: { id: true, idNumberEnc: true, holderNameEnc: true, childNameEnc: true },
      }),
    (c) => {
      lock(c.idNumberEnc);
      lock(c.holderNameEnc);
      lock(c.childNameEnc);
    },
  );

  // BIR keys are written once per version (the database locks them); a new version made by saving
  // the keys again is what moves them to the active key. Held changes are short-lived.
  await each(
    (after) =>
      db.birCredential.findMany({
        ...page(after),
        select: { id: true, appKeyEnc: true, passwordEnc: true, signingKeyEnc: true },
      }),
    (c) => {
      lock(c.appKeyEnc);
      lock(c.passwordEnc);
      lock(c.signingKeyEnc);
    },
  );
  // The BIR login keys last hours; one under a retired key is of use until it ends.
  await each(
    (after) =>
      db.birSession.findMany({
        where: { id: { gt: after }, expiresAt: { gt: new Date() } },
        orderBy: { id: 'asc' },
        take: PAGE,
        select: { id: true, sessionKeyEnc: true },
      }),
    (c) => lock(c.sessionKeyEnc),
  );
  await each(
    (after) =>
      db.pendingChange.findMany({
        where: { id: { gt: after }, status: 'pending' },
        orderBy: { id: 'asc' },
        take: PAGE,
        select: { id: true, payloadEnc: true },
      }),
    (c) => lock(c.payloadEnc),
  );

  const result = { activeVersion: ring.active, rotated, lockedByVersion };
  await db.$transaction((tx) =>
    appendAudit(tx, {
      companyId: null,
      actorType: 'system',
      actorName: 'field-key-rotate',
      module: 'security',
      action: 'field_key.rotate',
      after: result,
    }),
  );
  return result;
}
