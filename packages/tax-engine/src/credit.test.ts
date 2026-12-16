import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { Money } from '@eirs/shared';
import { creditShare, type LineAmounts } from './credit.js';
import { TaxInputError } from './types.js';

const line: LineAmounts = {
  total: '100.00',
  vatableSales: '89.29',
  vatAmount: '10.71',
  vatExemptSales: '0.00',
  zeroRatedSales: '0.00',
  regularDiscount: '5.00',
  specialDiscount: '0.00',
};

const minus = (a: LineAmounts, b: LineAmounts): LineAmounts => {
  const out = {} as LineAmounts;
  for (const k of Object.keys(line) as (keyof LineAmounts)[]) {
    out[k] = Money.parse(a[k]).minus(Money.parse(b[k])).toString();
  }
  return out;
};

describe('credit shares', () => {
  it('takes the part of the line that is returned', () => {
    const r = creditShare(line, '3', { qty: '1' });
    expect(r).toMatchObject({ qty: '1', total: '33.33', vatableSales: '29.76', vatAmount: '3.57' });
  });

  it('crediting a line in three returns adds up exactly to the line', () => {
    let left = line;
    let qty = 3;
    const got: string[] = [];
    while (qty > 0) {
      const r = creditShare(left, String(qty), { qty: '1' });
      got.push(r.total);
      left = minus(left, r);
      qty -= 1;
    }
    expect(got).toEqual(['33.33', '33.34', '33.33']);
    expect(Object.values(left).every((v) => v === '0.00')).toBe(true);
  });

  it('a price adjustment takes an amount and no quantity', () => {
    const r = creditShare(line, '3', { amount: '50.00' });
    expect(r.qty).toBe('0');
    expect(Money.parse(r.vatableSales).plus(Money.parse(r.vatAmount)).toString()).toBe('50.00');
  });

  it('refuses more than is left', () => {
    expect(() => creditShare(line, '2', { qty: '3' })).toThrow(TaxInputError);
    expect(() => creditShare(line, '2', { amount: '100.01' })).toThrow(TaxInputError);
    expect(() => creditShare(line, '2', { amount: '0.00' })).toThrow(TaxInputError);
    expect(() => creditShare(line, '0', { qty: '1' })).toThrow(TaxInputError);
  });

  it('a free line can be returned with no money', () => {
    const free = Object.fromEntries(Object.keys(line).map((k) => [k, '0.00'])) as never;
    expect(creditShare(free, '2', { qty: '1' }).total).toBe('0.00');
  });

  it('never exceeds what is left and always adds up, for any sequence of credits', () => {
    const centavos = fc.integer({ min: 0, max: 100_000 });
    const show = (n: number) => `${Math.floor(n / 100)}.${String(n % 100).padStart(2, '0')}`;
    fc.assert(
      fc.property(
        fc.tuple(centavos, centavos, centavos, centavos),
        fc.array(fc.integer({ min: 1, max: 100 }), { maxLength: 8 }),
        ([vatable, vat, exempt, zero], percents) => {
          let left: LineAmounts = {
            total: show(vatable + vat + exempt + zero),
            vatableSales: show(vatable),
            vatAmount: show(vat),
            vatExemptSales: show(exempt),
            zeroRatedSales: show(zero),
            regularDiscount: '1.00',
            specialDiscount: '2.00',
          };
          for (const percent of percents) {
            const total = Money.parse(left.total);
            if (total.isZero()) break;
            const amount = Money.round(total.decimal.times(percent).div(100));
            if (amount.isZero()) continue;
            const r = creditShare(left, '1', { amount: amount.toString() });
            const parts = [r.vatableSales, r.vatAmount, r.vatExemptSales, r.zeroRatedSales];
            expect(Money.sum(parts.map((p) => Money.parse(p))).toString()).toBe(r.total);
            left = minus(left, r);
            expect((Object.values(left) as string[]).some((v) => v.startsWith('-'))).toBe(false);
          }
        },
      ),
    );
  });
});
