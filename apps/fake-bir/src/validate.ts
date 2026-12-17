/**
 * Checks the fake server applies to each e-document, giving BIR's result codes.
 * Field names are assumption [A-5] (docs/fake-bir-assumptions.md); the rules behind each code
 * are confirmed from API Guide v2.3 §7.3.3.7.3 and JSON format v2.1.
 */
import { EIS_UNIQUE_ID_RE, MAX_LINES_PER_DOC, type ResultCode } from './protocol.js';

export interface EDocument {
  EisUniqueId?: unknown;
  DocType?: unknown;
  TransClass?: unknown;
  CompInvoiceId?: unknown;
  IssueDtm?: unknown;
  SellerTin?: unknown;
  SellerBranchCd?: unknown;
  CorrYN?: unknown;
  CorrectionCd?: unknown;
  PrevUniqueId?: unknown;
  TaxType?: unknown;
  TotalSales?: unknown;
  VatAmt?: unknown;
  ItemList?: unknown;
}

export interface ValidationContext {
  accreditationId: string;
  registeredTins: ReadonlySet<string>;
  /** EisUniqueIds already registered (normal, not corrections), with their seller TIN. */
  registered: ReadonlyMap<string, string>;
  /** Document types accepted. Debit memo (02) is dropped in JSON v2.1 [A-6]. */
  docTypes: ReadonlySet<string>;
}

const AMOUNT_RE = /^-?\d{1,15}\.\d{2}$/;
const DT_RE = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/;
const TRANS_CLASSES = new Set(['01', '02', '03', '04']);
const TAX_TYPES = new Set(['V', 'Z', 'E']);
const CORRECTION_CODES = new Set(['01', '02', '03', '04', '05', '09']);
const ZERO_PREV = '0'.repeat(24);

const isStr = (v: unknown): v is string => typeof v === 'string';

/** Returns the first failing result code, or SUC001. `transmittedAt` is BIR's receive time. */
export function validateDocument(
  doc: EDocument,
  ctx: ValidationContext,
  transmittedAt: Date,
): ResultCode {
  // Schema (SYN004): required fields, types, formats.
  if (
    !isStr(doc.EisUniqueId) ||
    !isStr(doc.DocType) ||
    !isStr(doc.TransClass) ||
    !isStr(doc.CompInvoiceId) ||
    doc.CompInvoiceId.length === 0 ||
    doc.CompInvoiceId.length > 50 ||
    !isStr(doc.IssueDtm) ||
    !isStr(doc.SellerTin) ||
    !/^\d{9}$/.test(doc.SellerTin) ||
    !isStr(doc.SellerBranchCd) ||
    !/^\d{5}$/.test(doc.SellerBranchCd) ||
    !isStr(doc.TaxType) ||
    !isStr(doc.TotalSales) ||
    !AMOUNT_RE.test(doc.TotalSales) ||
    !isStr(doc.VatAmt) ||
    !AMOUNT_RE.test(doc.VatAmt) ||
    !Array.isArray(doc.ItemList) ||
    doc.ItemList.length < 1 ||
    doc.ItemList.length > MAX_LINES_PER_DOC ||
    (doc.CorrYN !== 'Y' && doc.CorrYN !== 'N')
  ) {
    return 'SYN004';
  }

  if (!/^\d{2}$/.test(doc.DocType) || !ctx.docTypes.has(doc.DocType)) return 'ERR011';
  if (!TRANS_CLASSES.has(doc.TransClass)) return 'ERR014';
  if (!TAX_TYPES.has(doc.TaxType)) return 'ERR005';

  const id = EIS_UNIQUE_ID_RE.exec(doc.EisUniqueId);
  if (!id) return 'SYN004';

  // ERR001: seller TIN not registered with BIR.
  if (!ctx.registeredTins.has(doc.SellerTin)) return 'ERR001';

  // ERR002: issue datetime invalid, after transmission, or differs from the date in the ID.
  const dt = DT_RE.exec(doc.IssueDtm);
  if (!dt) return 'ERR002';
  const n = (i: number) => Number(dt[i]);
  const issuedUtc = Date.UTC(n(1), n(2) - 1, n(3), n(4) - 8, n(5), n(6));
  if (Number.isNaN(issuedUtc) || issuedUtc > transmittedAt.getTime()) return 'ERR002';
  if (id[1] !== `${dt[1]}${dt[2]}${dt[3]}`) return 'ERR002';

  // ERR006: cert number in the ID differs from the sender's.
  if (id[2] !== ctx.accreditationId) return 'ERR006';

  // ERR004: sign of sales and VAT differ, or VAT on exempt / zero-rated.
  const sales = Number(doc.TotalSales);
  const vat = Number(doc.VatAmt);
  if ((doc.TaxType === 'E' || doc.TaxType === 'Z') && vat !== 0) return 'ERR004';
  if (sales !== 0 && vat !== 0 && Math.sign(sales) !== Math.sign(vat)) return 'ERR004';

  // Corrections: need a code and the corrected document (ERR007).
  if (doc.CorrYN === 'Y') {
    if (!isStr(doc.CorrectionCd) || !CORRECTION_CODES.has(doc.CorrectionCd)) return 'SYN004';
    if (!isStr(doc.PrevUniqueId)) return 'ERR007';
    if (doc.PrevUniqueId !== ZERO_PREV) {
      const seller = ctx.registered.get(doc.PrevUniqueId);
      if (seller === undefined || seller !== doc.SellerTin) return 'ERR007';
    }
  } else {
    if (doc.PrevUniqueId !== undefined && doc.PrevUniqueId !== null && doc.PrevUniqueId !== '') {
      return 'ERR007';
    }
    // SYN003: already registered as a normal e-invoice.
    if (ctx.registered.has(doc.EisUniqueId)) return 'SYN003';
  }

  return 'SUC001';
}
