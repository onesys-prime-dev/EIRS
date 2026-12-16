import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { Dec, Money, parseRate } from './money.js';

describe('Money', () => {
  it('parses and prints two decimals', () => {
    expect(Money.parse('1234.5').toString()).toBe('1234.50');
    expect(Money.parse('0').toString()).toBe('0.00');
  });

  it('rejects bad input', () => {
    for (const s of ['1.234', 'abc', '', '1e5', ' 1', 'NaN']) {
      expect(() => Money.parse(s)).toThrow(RangeError);
    }
  });

  it('rounds half-up', () => {
    expect(Money.round(new Dec('0.005')).toString()).toBe('0.01');
    expect(Money.round(new Dec('2.675')).toString()).toBe('2.68');
    expect(Money.round(new Dec('-2.675')).toString()).toBe('-2.68');
  });

  it('adds exactly (no binary float error)', () => {
    expect(Money.parse('0.10').plus(Money.parse('0.20')).toString()).toBe('0.30');
  });

  it('sum equals the sum of cents for any list', () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: -1_000_000_00, max: 1_000_000_00 })), (cents) => {
        const total = Money.sum(cents.map((c) => Money.round(new Dec(c).div(100))));
        const expected = cents.reduce((a, b) => a + b, 0);
        expect(total.decimal.times(100).toNumber()).toBe(expected);
      }),
    );
  });

  it('parses rates', () => {
    expect(parseRate('0.12').toString()).toBe('0.12');
    expect(() => parseRate('1.5')).toThrow();
  });
});
