/** Loads the VAT rate and discount rules in force on a date, for the engine. */
import type { DiscountRule as RuleRow, TaxRate, TenantClient } from '@eirs/db';
import { AppError, type ProductFlag } from '@eirs/shared';
import {
  pickDiscountRules,
  pickVatRate,
  type DiscountRuleRow,
  type VatRateRow,
} from '@eirs/tax-engine';

export const day = (d: Date): string => d.toISOString().slice(0, 10);

export const rateRow = (r: TaxRate): VatRateRow => ({
  companyId: r.companyId,
  vatRate: r.vatRate.toString(),
  effectiveFrom: day(r.effectiveFrom),
});

export const ruleRow = (r: RuleRow): DiscountRuleRow => ({
  companyId: r.companyId,
  category: r.category,
  rate: r.rate.toString(),
  vatExempt: r.vatExempt,
  eligibleFlag: r.eligibleFlag as ProductFlag,
  excludedFlags: r.excludedFlags as ProductFlag[],
  capAmount: r.capAmount === null ? null : r.capAmount.toString(),
  effectiveFrom: day(r.effectiveFrom),
  active: r.active,
});

type TaxReader = Pick<TenantClient, 'taxRate' | 'discountRule'>;

export async function loadTaxContext(db: TaxReader, date: string) {
  const [rates, rules] = await Promise.all([
    db.taxRate.findMany(),
    db.discountRule.findMany({ where: { active: true } }),
  ]);
  const vatRate = pickVatRate(rates.map(rateRow), date);
  if (vatRate === null) {
    throw new AppError('VALIDATION_FAILED', 'date', 'No VAT rate applies on this date.');
  }
  return { vatRate, rules: pickDiscountRules(rules.map(ruleRow), date) };
}
