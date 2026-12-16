import type { DiscountCategory, ProductFlag, TaxType } from '@eirs/shared';

/** A discount rule in force (chosen by date and approval; see rules.ts). */
export interface DiscountRule {
  category: DiscountCategory;
  /** e.g. "0.200000" */
  rate: string;
  vatExempt: boolean;
  eligibleFlag: ProductFlag;
  excludedFlags: readonly ProductFlag[];
  /** Largest discount per transaction, e.g. "125.00"; null = none. */
  capAmount: string | null;
}

export interface TaxLine {
  qty: string;
  unitPrice: string;
  priceIncludesVat: boolean;
  taxType: TaxType;
  /** Regular (promo) discount in money, in the same VAT basis as the price. */
  lineDiscount?: string;
  flags?: readonly ProductFlag[];
}

export interface Claim {
  category: DiscountCategory;
  /** 1-based line numbers the claim covers. */
  lineNos: readonly number[];
  /**
   * For shared items (a group meal): the number of diners. The claimant's share is
   * VAT-exclusive total ÷ diners (RMC 38-2012). Omitted: the claimant takes the whole line.
   */
  diners?: number;
}

export interface TaxInput {
  /** A non-VAT seller charges no VAT. */
  vatRegistered: boolean;
  vatRate: string;
  lines: readonly TaxLine[];
  claims?: readonly Claim[];
  rules: readonly DiscountRule[];
}

/** All amounts are strings with 2 decimals. */
export interface LineResult {
  lineNo: number;
  gross: string;
  regularDiscount: string;
  specialDiscount: string;
  /** VAT taken out of a VAT-inclusive price because of exemption or a smaller taxable amount. */
  vatRemoved: string;
  vatableSales: string;
  vatAmount: string;
  vatExemptSales: string;
  zeroRatedSales: string;
  total: string;
}

export interface Totals {
  gross: string;
  regularDiscount: string;
  specialDiscount: string;
  vatRemoved: string;
  vatableSales: string;
  vatAmount: string;
  vatExemptSales: string;
  zeroRatedSales: string;
  totalDue: string;
}

export interface ClaimResult {
  category: DiscountCategory;
  claimIndex: number;
  /** The claimant's share of the price, before the discount, on lines where it applied. */
  gross: string;
  discount: string;
  vatRemoved: string;
  /** VAT-exempt sales under this claim, after the discount. */
  exemptSales: string;
  /** What the claimant's share comes to. */
  total: string;
  /** Lines where the claim did not apply, and why. */
  notApplied: {
    lineNo: number;
    reason: 'not_eligible' | 'excluded_item' | 'promo_better' | 'no_rule';
  }[];
}

export interface TaxResult {
  lines: LineResult[];
  totals: Totals;
  claims: ClaimResult[];
  /** Totals per BIR transaction class (system-design §6.3): one e-document per non-empty class. */
  classTotals: { vatable: string; zeroRated: string; exempt: string };
}

/** Input that the engine refuses (bad amounts, unknown line numbers, shares above 1). */
export class TaxInputError extends Error {}
