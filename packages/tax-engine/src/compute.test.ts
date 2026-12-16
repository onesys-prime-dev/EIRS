/** Accounting's case files (cases/*.json) and property tests (system-design §6.3). */
import { readdirSync, readFileSync } from 'node:fs';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { Money, SEED_DISCOUNT_RULES, SEED_VAT_RATE, TAX_TYPES, PRODUCT_FLAGS } from '@eirs/shared';
import { compute } from './compute.js';
import { TaxInputError, type DiscountRule, type TaxInput, type TaxResult } from './types.js';

const RULES: DiscountRule[] = SEED_DISCOUNT_RULES.map(
  ({ effectiveFrom: _e, source: _s, ...r }) => r,
);

interface Case {
  source: string;
  input: Partial<TaxInput> & Pick<TaxInput, 'lines'>;
  expect: {
    totals?: Partial<TaxResult['totals']>;
    classTotals?: Partial<TaxResult['classTotals']>;
    claims?: object[];
  };
}

const dir = new URL('../cases/', import.meta.url);

describe('accounting cases', () => {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the folder of case files
  const files = readdirSync(dir).filter((f) => f.endsWith('.json'));

  it('finds the cases', () => {
    expect(files.length).toBeGreaterThanOrEqual(13);
  });

  for (const file of files) {
    it(file, () => {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- a case file in that folder
      const c = JSON.parse(readFileSync(new URL(file, dir), 'utf8')) as Case;
      const r = compute({
        vatRegistered: true,
        vatRate: SEED_VAT_RATE.vatRate,
        rules: RULES,
        ...c.input,
      });
      expect(r.totals).toMatchObject(c.expect.totals ?? {});
      if (c.expect.classTotals) expect(r.classTotals).toMatchObject(c.expect.classTotals);
      if (c.expect.claims) expect(r.claims).toMatchObject(c.expect.claims);
    });
  }
});

describe('input checks', () => {
  const base = { vatRegistered: true, vatRate: '0.12', rules: RULES };
  const line = { qty: '1', unitPrice: '100', priceIncludesVat: true, taxType: 'VATABLE' as const };

  it('refuses bad input', () => {
    const bad: Partial<TaxInput>[] = [
      { lines: [] },
      { lines: [{ ...line, qty: '0' }] },
      { lines: [{ ...line, unitPrice: '-1' }] },
      { lines: [{ ...line, unitPrice: '1e5' }] },
      { lines: [{ ...line, lineDiscount: '100.01' }] },
      { lines: [line], claims: [{ category: 'SC', lineNos: [2] }] },
      { lines: [line], claims: [{ category: 'SC', lineNos: [1], diners: 0 }] },
      { lines: [line], vatRate: '1.5' },
    ];
    for (const b of bad) {
      expect(() => compute({ ...base, lines: [line], ...b })).toThrow();
    }
  });

  it('refuses two claims that cover the whole line', () => {
    const lines = [{ ...line, flags: ['sc_pwd_general' as const] }];
    const claims = [
      { category: 'SC' as const, lineNos: [1] },
      { category: 'PWD' as const, lineNos: [1] },
    ];
    expect(() => compute({ ...base, lines, claims })).toThrow(TaxInputError);
  });
});

// ───────── properties ─────────

const cents = (n: number) => `${Math.floor(n / 100)}.${String(n % 100).padStart(2, '0')}`;

const lineArb = fc.record({
  qtyH: fc.integer({ min: 1, max: 2000 }),
  price: fc.integer({ min: 0, max: 100_000_00 }),
  priceIncludesVat: fc.boolean(),
  taxType: fc.constantFrom(...TAX_TYPES),
  promoPct: fc.integer({ min: 0, max: 100 }),
  flags: fc.subarray([...PRODUCT_FLAGS]),
});

const claimArb = fc.record({
  category: fc.constantFrom(...SEED_DISCOUNT_RULES.map((r) => r.category)),
  lineMask: fc.array(fc.boolean(), { minLength: 5, maxLength: 5 }),
  diners: fc.option(fc.integer({ min: 2, max: 9 }), { nil: undefined }),
});

const inputArb = fc.record({
  vatRegistered: fc.boolean(),
  lines: fc.array(lineArb, { minLength: 1, maxLength: 5 }),
  claims: fc.array(claimArb, { maxLength: 3 }),
});

type Gen = typeof inputArb extends fc.Arbitrary<infer T> ? T : never;

function toInput(g: Gen): TaxInput {
  const lines = g.lines.map((l) => {
    const qty = cents(l.qtyH);
    const unitPrice = cents(l.price);
    const gross = Money.round(Money.parse(unitPrice).decimal.times(qty));
    const promo = Money.round(gross.decimal.times(l.promoPct).div(100));
    return {
      qty,
      unitPrice,
      priceIncludesVat: l.priceIncludesVat,
      taxType: l.taxType,
      lineDiscount: promo.toString(),
      flags: l.flags,
    };
  });
  const claims = g.claims
    .map((c) => ({
      category: c.category,
      diners: c.diners,
      lineNos: lines.map((_, i) => i + 1).filter((n) => c.lineMask[n - 1]),
    }))
    .filter((c) => c.lineNos.length > 0);
  return { vatRegistered: g.vatRegistered, vatRate: '0.12', rules: RULES, lines, claims };
}

const D = (s: string) => Money.parse(s);

describe('properties', () => {
  it('totals are sums of lines, nothing is negative and each line balances', () => {
    fc.assert(
      fc.property(inputArb, (g) => {
        const input = toInput(g);
        let r: TaxResult;
        try {
          r = compute(input);
        } catch (e) {
          // Claims covering more than a whole line are refused by design.
          if (e instanceof TaxInputError) return;
          throw e;
        }
        const keys = [
          'gross',
          'regularDiscount',
          'specialDiscount',
          'vatRemoved',
          'vatableSales',
          'vatAmount',
          'vatExemptSales',
          'zeroRatedSales',
        ] as const;
        for (const k of keys) {
          expect(Money.sum(r.lines.map((l) => D(l[k]))).toString()).toBe(r.totals[k]);
        }
        expect(Money.sum(r.lines.map((l) => D(l.total))).toString()).toBe(r.totals.totalDue);

        r.lines.forEach((l, i) => {
          for (const k of [...keys, 'total'] as const) expect(D(l[k]).isNegative()).toBe(false);
          expect(
            Money.sum(
              [l.vatableSales, l.vatAmount, l.vatExemptSales, l.zeroRatedSales].map(D),
            ).toString(),
          ).toBe(l.total);
          const src = input.lines[i]!;
          const taxedOnTop =
            input.vatRegistered && src.taxType === 'VATABLE' && !src.priceIncludesVat;
          const reconciled = D(l.gross)
            .minus(D(l.regularDiscount))
            .minus(D(l.specialDiscount))
            .minus(D(l.vatRemoved));
          expect((taxedOnTop ? reconciled.plus(D(l.vatAmount)) : reconciled).toString()).toBe(
            l.total,
          );
          if (!taxedOnTop) expect(D(l.total).cmp(D(l.gross))).toBeLessThanOrEqual(0);
        });

        const classes = Money.sum(
          [r.classTotals.vatable, r.classTotals.zeroRated, r.classTotals.exempt].map(D),
        );
        expect(classes.toString()).toBe(r.totals.totalDue);
      }),
      { numRuns: 2000 },
    );
  });
});
