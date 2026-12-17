/**
 * Builds BIR's e-document JSON (JSON format v2.1) from one e-document of ours.
 * Field names marked [A-5] are guesses listed in docs/fake-bir-assumptions.md; they are checked
 * against BIR's files when those are saved to docs/bir/ (S0.10) and against the certification tests (S6.9).
 */
import { MAX_LINES_PER_DOC, phIssueDtm } from './protocol.js';

export type TaxCode = 'V' | 'Z' | 'E';

export interface EDocLine {
  lineNo: number;
  description: string;
  unit: string;
  qty: string;
  unitPrice: string;
  /** Net amount of the line for this class (sales, without VAT). */
  amount: string;
  vatAmount: string;
  taxType: TaxCode;
}

export interface EDocInput {
  eisUniqueId: string;
  /** 01 = invoice, 03 = credit memo (JSON v2.1 drops 02, debit memo). */
  docType: '01' | '03';
  /** 01 VATable, 02 zero-rated, 03 exempt. (04, RBE local sales, is not used.) */
  transClass: '01' | '02' | '03';
  /** The number printed on the document. */
  documentNo: string;
  issuedAt: Date;
  seller: { tin: string; branchCode: string; name: string };
  buyer: { name: string | null; tin: string | null; branchCode: string | null };
  totalSales: string;
  vatAmount: string;
  totalAmount: string;
  /** Credit memos: the code, and the e-document being corrected (24 characters). */
  correction?: { code: string; prevUniqueId: string };
  lines: EDocLine[];
}

const TAX_FOR_CLASS = { '01': 'V', '02': 'Z', '03': 'E' } as const;

/** BIR's correction codes for a memo's reason [A-18: the meanings are not in the research]. */
export const CORRECTION_CODE = { RETURN: '01', PRICE_ADJUSTMENT: '02', ERROR: '09' } as const;

export interface BirEDocument {
  EisUniqueId: string;
  DocType: string;
  TransClass: string;
  CompInvoiceId: string;
  IssueDtm: string;
  SellerTin: string;
  SellerBranchCd: string;
  SellerName: string;
  BuyerName?: string;
  BuyerTin?: string;
  BuyerBranchCd?: string;
  CorrYN: 'Y' | 'N';
  CorrectionCd?: string;
  PrevUniqueId?: string;
  TaxType: TaxCode;
  TotalSales: string;
  VatAmt: string;
  TotalAmt: string;
  ItemList: Array<Record<string, string | number>>;
}

const AMOUNT_RE = /^-?\d{1,15}\.\d{2}$/;

function amount(name: string, v: string): string {
  if (!AMOUNT_RE.test(v)) throw new RangeError(`${name} is not an amount with two decimals`);
  return v;
}

export function buildEDocument(d: EDocInput): BirEDocument {
  if (d.lines.length < 1 || d.lines.length > MAX_LINES_PER_DOC) {
    throw new RangeError(`An e-document has 1 to ${MAX_LINES_PER_DOC} lines`);
  }
  if (!/^\d{9}$/.test(d.seller.tin)) throw new RangeError('Seller TIN must be 9 digits');
  if (!/^\d{5}$/.test(d.seller.branchCode)) throw new RangeError('Branch code must be 5 digits');
  const taxType = TAX_FOR_CLASS[d.transClass];
  // A credit memo carries negative amounts: sales and VAT of the same sign [A-15].
  const sign = d.docType === '03' ? -1 : 1;
  const signed = (name: string, v: string) => {
    amount(name, v);
    if (sign === 1 || /^0+\.00$/.test(v)) return v;
    return v.startsWith('-') ? v : `-${v}`;
  };
  const doc: BirEDocument = {
    EisUniqueId: d.eisUniqueId,
    DocType: d.docType,
    TransClass: d.transClass,
    CompInvoiceId: d.documentNo,
    IssueDtm: phIssueDtm(d.issuedAt),
    SellerTin: d.seller.tin,
    SellerBranchCd: d.seller.branchCode,
    SellerName: d.seller.name,
    CorrYN: d.correction ? 'Y' : 'N',
    TaxType: taxType,
    TotalSales: signed('TotalSales', d.totalSales),
    VatAmt: signed('VatAmt', d.vatAmount),
    TotalAmt: signed('TotalAmt', d.totalAmount),
    ItemList: d.lines.map((l) => ({
      LineNo: l.lineNo,
      ItemDesc: l.description,
      Unit: l.unit,
      Qty: l.qty,
      UnitPrice: l.unitPrice,
      Amount: signed('Amount', l.amount),
      VatAmt: signed('Line VatAmt', l.vatAmount),
      TaxType: l.taxType,
    })),
  };
  if (d.buyer.name) doc.BuyerName = d.buyer.name;
  if (d.buyer.tin) doc.BuyerTin = d.buyer.tin;
  if (d.buyer.branchCode) doc.BuyerBranchCd = d.buyer.branchCode;
  if (d.correction) {
    doc.CorrectionCd = d.correction.code;
    doc.PrevUniqueId = d.correction.prevUniqueId;
  }
  return doc;
}
