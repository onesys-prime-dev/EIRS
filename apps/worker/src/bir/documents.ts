/**
 * Turns one e-document row into what BIR is sent, after checking that the stored invoice or memo
 * is still exactly what was issued (SEC-IN-4). A mismatch is a SEV-1: the document is not sent.
 */
import { decryptField, type KeyRing } from '@eirs/crypto';
import {
  eisContentHash,
  invoiceUnchanged,
  memoUnchanged,
  type EisDocument,
  type PrismaClient,
} from '@eirs/db';
import { CORRECTION_CODE, type EDocInput, type EDocLine } from '@eirs/bir-adapter';

export type Loaded =
  | { ok: true; input: EDocInput; documentStatus: 'issued' | 'cancelled' }
  | { ok: false; reason: 'changed' | 'missing' | 'unsupported'; detail: string };

const CLASS_OF = { VATABLE: '01', ZERO_RATED: '02', EXEMPT: '03' } as const;
const TAX_CODE_OF_CLASS = { '01': 'V', '02': 'Z', '03': 'E' } as const;

const ZERO_PREV = '0'.repeat(24);

interface Line {
  lineNo: number;
  description: string;
  unit: string;
  qty: { toFixed(digits: number): string };
  unitPrice: { toFixed(digits: number): string };
  taxType: keyof typeof CLASS_OF;
  vatableAmount: { toFixed(digits: number): string };
  vatAmount: { toFixed(digits: number): string };
  exemptAmount: { toFixed(digits: number): string };
  zeroRatedAmount: { toFixed(digits: number): string };
}

/**
 * The lines of one class. A line belongs to every class it has money in, not only to the class of
 * the item: a Senior Citizen, PWD or Solo Parent discount makes (part of) a VATable item
 * VAT-exempt, so one line can appear in two e-documents, each with its own share. A line with no
 * money at all (given free) stays with the class of the item.
 */
function linesFor(items: readonly Line[], transClass: string): EDocLine[] {
  const shares = (i: Line) => ({
    '01': i.vatableAmount.toFixed(2),
    '02': i.zeroRatedAmount.toFixed(2),
    '03': i.exemptAmount.toFixed(2),
  });
  const isZero = (v: string) => /^-?0+\.00$/.test(v);
  return items.flatMap((i) => {
    const share = shares(i);
    const amount = share[transClass as keyof typeof share];
    const free = Object.values(share).every(isZero);
    if (free ? CLASS_OF[i.taxType] !== transClass : isZero(amount)) return [];
    return [
      {
        lineNo: i.lineNo,
        description: i.description,
        unit: i.unit,
        qty: i.qty.toFixed(4),
        unitPrice: i.unitPrice.toFixed(4),
        amount,
        vatAmount: transClass === '01' ? i.vatAmount.toFixed(2) : '0.00',
        taxType: TAX_CODE_OF_CLASS[transClass as keyof typeof TAX_CODE_OF_CLASS],
      },
    ];
  });
}

export async function loadEDocument(
  db: PrismaClient,
  ring: KeyRing,
  eis: EisDocument,
): Promise<Loaded> {
  const stored = (hash: string) =>
    eisContentHash({
      documentType: eis.documentType,
      documentHash: hash,
      eisUniqueId: eis.eisUniqueId,
      transClass: eis.transClass,
      sales: eis.salesAmount.toFixed(2),
      vat: eis.vatAmount.toFixed(2),
      total: eis.totalAmount.toFixed(2),
    });

  if (eis.documentType === 'invoice') {
    const inv = await db.invoice.findUnique({
      where: { companyId_id: { companyId: eis.companyId, id: eis.documentId } },
      include: { items: { orderBy: { lineNo: 'asc' } }, claims: true },
    });
    if (!inv) return { ok: false, reason: 'missing', detail: 'invoice not found' };
    if (!invoiceUnchanged(inv, inv.items, inv.claims)) {
      return { ok: false, reason: 'changed', detail: 'invoice differs from its fingerprint' };
    }
    if (!stored(Buffer.from(inv.contentHash).toString('hex')).equals(eis.contentHash)) {
      return { ok: false, reason: 'changed', detail: 'e-document differs from its fingerprint' };
    }
    const tin = inv.buyerTinEnc
      ? decryptField(ring, inv.buyerTinEnc, {
          companyId: inv.companyId,
          table: 'invoices',
          column: 'buyer_tin',
          rowId: inv.id,
        })
      : null;
    return {
      ok: true,
      documentStatus: inv.status,
      input: {
        eisUniqueId: eis.eisUniqueId,
        docType: '01',
        transClass: eis.transClass as '01' | '02' | '03',
        documentNo: inv.serialNo,
        issuedAt: inv.issuedAt,
        seller: {
          tin: inv.sellerTin,
          branchCode: inv.sellerBranchCode,
          name: inv.sellerRegisteredName,
        },
        buyer: { name: inv.buyerName, tin, branchCode: inv.buyerBranchCode },
        totalSales: eis.salesAmount.toFixed(2),
        vatAmount: eis.vatAmount.toFixed(2),
        totalAmount: eis.totalAmount.toFixed(2),
        lines: linesFor(inv.items, eis.transClass),
      },
    };
  }

  const memo = await db.memo.findUnique({
    where: { companyId_id: { companyId: eis.companyId, id: eis.documentId } },
    include: { items: { orderBy: { lineNo: 'asc' } }, invoice: true },
  });
  if (!memo) return { ok: false, reason: 'missing', detail: 'memo not found' };
  if (memo.memoType !== 'CREDIT') {
    // JSON v2.1 has no debit memo; an increase goes on a new invoice [A-6].
    return { ok: false, reason: 'unsupported', detail: 'debit memos are not in BIR format v2.1' };
  }
  if (!memoUnchanged(memo, memo.items)) {
    return { ok: false, reason: 'changed', detail: 'memo differs from its fingerprint' };
  }
  if (!stored(Buffer.from(memo.contentHash).toString('hex')).equals(eis.contentHash)) {
    return { ok: false, reason: 'changed', detail: 'e-document differs from its fingerprint' };
  }
  const inv = memo.invoice;
  const tin = inv.buyerTinEnc
    ? decryptField(ring, inv.buyerTinEnc, {
        companyId: inv.companyId,
        table: 'invoices',
        column: 'buyer_tin',
        rowId: inv.id,
      })
    : null;
  return {
    ok: true,
    documentStatus: memo.status,
    input: {
      eisUniqueId: eis.eisUniqueId,
      docType: '03',
      transClass: eis.transClass as '01' | '02' | '03',
      documentNo: memo.serialNo,
      issuedAt: memo.issuedAt,
      seller: {
        tin: inv.sellerTin,
        branchCode: inv.sellerBranchCode,
        name: inv.sellerRegisteredName,
      },
      buyer: { name: inv.buyerName, tin, branchCode: inv.buyerBranchCode },
      totalSales: eis.salesAmount.toFixed(2),
      vatAmount: eis.vatAmount.toFixed(2),
      totalAmount: eis.totalAmount.toFixed(2),
      correction: {
        code: CORRECTION_CODE[memo.reasonCode],
        prevUniqueId: eis.originalEisUniqueId ?? ZERO_PREV,
      },
      lines: linesFor(memo.items, eis.transClass),
    },
  };
}
