/** One BIR e-document for each transaction class on an invoice or memo (data-model §6). */
import { randomInt } from 'node:crypto';
import { eisContentHash, type DocumentType, type TenantClient } from '@eirs/db';
import { AppError, Dec, Money, uuidv7 } from '@eirs/shared';

const EIS_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

/** YYYYMMDD + EIS certificate number (8) + 8 random characters (BIR API guide). */
export function eisUniqueId(date: string, certNumber: string): string {
  let random = '';
  for (let i = 0; i < 8; i++) random += EIS_ALPHABET.charAt(randomInt(EIS_ALPHABET.length));
  return `${date.replaceAll('-', '')}${certNumber}${random}`;
}

export interface EisInput {
  companyId: string;
  documentType: DocumentType;
  documentId: string;
  /** The document's own fingerprint. */
  documentHash: Buffer;
  certNumber: string;
  /** Manila date the document was issued. */
  date: string;
  now: Date;
  amounts: {
    vatableSales: string;
    vatAmount: string;
    vatExemptSales: string;
    zeroRatedSales: string;
  };
  /** For a memo: the unique ID it corrects, by class. */
  originals?: ReadonlyMap<string, string>;
}

export async function createEisDocuments(
  tx: Pick<TenantClient, 'eisDocument'>,
  input: EisInput,
): Promise<void> {
  const { amounts: a } = input;
  const classes = [
    { transClass: '01', sales: a.vatableSales, vat: a.vatAmount },
    { transClass: '02', sales: a.zeroRatedSales, vat: '0.00' },
    { transClass: '03', sales: a.vatExemptSales, vat: '0.00' },
  ].filter((c) => new Dec(c.sales).gt(0));

  await tx.eisDocument.createMany({
    data: classes.map((c) => {
      const eisId = eisUniqueId(input.date, input.certNumber);
      const total = Money.sum([Money.parse(c.sales), Money.parse(c.vat)]).toString();
      return {
        id: uuidv7(),
        companyId: input.companyId,
        documentType: input.documentType,
        documentId: input.documentId,
        transClass: c.transClass,
        eisUniqueId: eisId,
        originalEisUniqueId: input.originals?.get(c.transClass) ?? null,
        salesAmount: c.sales,
        vatAmount: c.vat,
        totalAmount: total,
        contentHash: eisContentHash({
          documentType: input.documentType,
          documentHash: input.documentHash.toString('hex'),
          eisUniqueId: eisId,
          transClass: c.transClass,
          sales: c.sales,
          vat: c.vat,
          total,
        }),
        createdAt: input.now,
      };
    }),
  });
}

/**
 * Take first, before locking the invoice or memo: the sender locks e-documents and then their
 * invoices, and cancelling must lock in the same order or the two can deadlock.
 */
export async function lockEisDocuments(
  tx: Pick<TenantClient, '$queryRaw'>,
  companyId: string,
  documentType: DocumentType,
  documentId: string,
): Promise<void> {
  await tx.$queryRaw`
    SELECT id FROM eis_documents
    WHERE company_id = ${companyId} AND document_type = ${documentType}
      AND document_id = ${documentId}
    FOR UPDATE`;
}

/**
 * A cancelled invoice or memo has nothing left to send: its e-documents leave every "waiting"
 * and "needs action" count. One BIR has registered keeps that state.
 */
export async function cancelEisDocuments(
  tx: Pick<TenantClient, 'eisDocument'>,
  documentType: DocumentType,
  documentId: string,
): Promise<string[]> {
  const docs = await tx.eisDocument.findMany({
    where: { documentType, documentId },
    select: { id: true },
  });
  await tx.eisDocument.updateMany({
    where: { documentType, documentId, status: { not: 'registered' } },
    data: { status: 'cancelled', nextAttemptAt: null },
  });
  return docs.map((d) => d.id);
}

/**
 * A try that certainly left BIR with nothing: it never got there, or BIR refused the whole request
 * with an error code. Not E14 (BIR has that submission) nor E99 (BIR's own error: unknown).
 */
function neverTaken(t: { status: string; resultCode: string | null }): boolean {
  if (t.status !== 'error' || !t.resultCode) return false;
  if (t.resultCode === 'NOT_SENT') return true;
  return /^E\d\d$/.test(t.resultCode) && t.resultCode !== 'E14' && t.resultCode !== 'E99';
}

/**
 * Refuses (CANCEL_NOT_ALLOWED) unless BIR allows the cancelling. It does while the document has
 * not reached BIR: nothing sent yet, or every try so far failed before BIR took anything. Also
 * when what was sent can never be accepted: its unique ID carries an EIS certificate number the
 * company no longer has (BIR refuses it, ERR006, however often it is sent), and BIR neither took
 * it nor may still be holding it. The caller locks the invoice row, which the sender locks too
 * before it takes a document.
 */
export async function assertBirAllowsCancel(
  tx: Pick<TenantClient, 'eisDocument' | 'transmission' | 'company'>,
  companyId: string,
  documentType: DocumentType,
  documentId: string,
): Promise<void> {
  const docs = await tx.eisDocument.findMany({
    where: { documentType, documentId },
    select: { id: true, status: true, eisUniqueId: true },
  });
  const started = docs.filter((d) => d.status !== 'pending');
  if (started.length === 0) return;
  const failing = started.every(
    (d) => d.status === 'retrying' || d.status === 'failed_needs_action',
  );
  const tries = await tx.transmission.findMany({
    where: { eisDocumentId: { in: started.map((d) => d.id) } },
    select: { eisDocumentId: true, status: true, resultCode: true },
  });
  const maybeThere = tries.some((t) =>
    ['sent', 'accepted', 'duplicate', 'unknown'].includes(t.status),
  );
  // The standard message: BIR has it, or may have it.
  if (!failing || maybeThere) throw new AppError('CANCEL_NOT_ALLOWED');
  // Each one was tried, and none of the tries got anything to BIR. (A document that failed our
  // own checks has no try at all and stays: a changed record must not be quietly cancelled.)
  const tried = started.every((d) => tries.some((t) => t.eisDocumentId === d.id));
  if (tried && tries.every(neverTaken)) return;
  const company = await tx.company.findUniqueOrThrow({
    where: { id: companyId },
    select: { eisCertNumber: true },
  });
  const cert = company.eisCertNumber;
  // YYYYMMDD + certificate number (8) + 8 random characters.
  if (!cert || started.some((d) => d.eisUniqueId.slice(8, 16) === cert)) {
    throw new AppError(
      'CANCEL_NOT_ALLOWED',
      undefined,
      'BIR has not accepted this document. If your EIS certificate number was wrong, correct it under Settings → Company, then cancel. Otherwise fix what BIR refused and send it again.',
    );
  }
}
