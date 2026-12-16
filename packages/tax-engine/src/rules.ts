/**
 * Picks the VAT rate and discount rules in force on a business date (YYYY-MM-DD, Asia/Manila).
 * A company's own row beats the system default; among a company's rows the latest start date
 * not after the date wins. Discount rules count only once approved and active.
 */
import type { DiscountCategory } from '@eirs/shared';
import type { DiscountRule } from './types.js';

export interface VatRateRow {
  companyId: string | null;
  vatRate: string;
  effectiveFrom: string;
}

export interface DiscountRuleRow extends DiscountRule {
  companyId: string | null;
  effectiveFrom: string;
  active: boolean;
}

export function pickVatRate(rows: readonly VatRateRow[], date: string): string | null {
  const usable = rows.filter((r) => r.effectiveFrom <= date);
  const latest = (xs: VatRateRow[]) =>
    xs.sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom)).at(-1);
  const own = latest(usable.filter((r) => r.companyId !== null));
  return (own ?? latest(usable.filter((r) => r.companyId === null)))?.vatRate ?? null;
}

/** The winning row of each category, with whatever extra fields the caller put on it. */
export function pickDiscountRows<T extends DiscountRuleRow>(rows: readonly T[], date: string): T[] {
  const best = new Map<DiscountCategory, T>();
  for (const r of rows) {
    if (!r.active || r.effectiveFrom > date) continue;
    const cur = best.get(r.category);
    const better =
      !cur ||
      (cur.companyId === null && r.companyId !== null) ||
      ((cur.companyId === null) === (r.companyId === null) && r.effectiveFrom > cur.effectiveFrom);
    if (better) best.set(r.category, r);
  }
  return [...best.values()];
}

export function pickDiscountRules(rows: readonly DiscountRuleRow[], date: string): DiscountRule[] {
  return pickDiscountRows(rows, date).map(
    ({ companyId: _c, effectiveFrom: _e, active: _a, ...rule }) => rule,
  );
}
