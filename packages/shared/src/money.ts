import { Decimal } from 'decimal.js';

/**
 * Money and quantities (system-design §3.3).
 * Amounts are carried as strings in JSON and as Decimal in code; JS numbers are never used for money.
 * Rounding is half-up to 2 decimals per line; totals are sums of rounded lines.
 */
export const Dec = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
export type Dec = Decimal;

// Bounded quantifiers, no nesting: safe from catastrophic backtracking.
// eslint-disable-next-line security/detect-unsafe-regex
const MONEY_RE = /^-?\d{1,16}(\.\d{1,2})?$/;
// eslint-disable-next-line security/detect-unsafe-regex
const PRICE_RE = /^-?\d{1,14}(\.\d{1,4})?$/;
// eslint-disable-next-line security/detect-unsafe-regex
const RATE_RE = /^\d(\.\d{1,6})?$/;

export class Money {
  private constructor(private readonly value: Decimal) {}

  static readonly ZERO = new Money(new Dec(0));

  /** From an API/database string such as "1234.50". Throws on anything else. */
  static parse(s: string): Money {
    if (!MONEY_RE.test(s)) throw new RangeError(`Invalid money amount: ${s}`);
    return new Money(new Dec(s));
  }

  /** From an exact Decimal; rounds half-up to 2 places. */
  static round(d: Decimal): Money {
    return new Money(d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP));
  }

  static sum(items: readonly Money[]): Money {
    return items.reduce((a, b) => a.plus(b), Money.ZERO);
  }

  plus(o: Money): Money {
    return new Money(this.value.plus(o.value));
  }

  minus(o: Money): Money {
    return new Money(this.value.minus(o.value));
  }

  /** Exact value, for further calculation before the next rounding. */
  get decimal(): Decimal {
    return this.value;
  }

  isZero(): boolean {
    return this.value.isZero();
  }

  isNegative(): boolean {
    return this.value.isNegative() && !this.value.isZero();
  }

  cmp(o: Money): -1 | 0 | 1 {
    return this.value.cmp(o.value) as -1 | 0 | 1;
  }

  equals(o: Money): boolean {
    return this.value.eq(o.value);
  }

  min(o: Money): Money {
    return this.cmp(o) <= 0 ? this : o;
  }

  /** Always 2 decimals, e.g. "1234.50". */
  toString(): string {
    // Decimal.toFixed is exact (not Number.toFixed); the only allowed use.
    // eslint-disable-next-line no-restricted-syntax
    return this.value.toFixed(2);
  }

  toJSON(): string {
    return this.toString();
  }
}

/** Parses a unit price or quantity string (up to 4 decimals). */
export function parseQty(s: string): Decimal {
  if (!PRICE_RE.test(s)) throw new RangeError(`Invalid quantity or price: ${s}`);
  return new Dec(s);
}

/** Parses a rate such as "0.12" or "0.200000". */
export function parseRate(s: string): Decimal {
  if (!RATE_RE.test(s)) throw new RangeError(`Invalid rate: ${s}`);
  const d = new Dec(s);
  if (d.gt(1)) throw new RangeError(`Rate above 1: ${s}`);
  return d;
}

export const moneyPattern = MONEY_RE;
export const pricePattern = PRICE_RE;
export const ratePattern = RATE_RE;

/** A unit price or quantity as a string with up to 4 decimals, without trailing zeros. */
export function formatQty(d: Decimal): string {
  // Decimal.toFixed is exact (not Number.toFixed).
  // eslint-disable-next-line no-restricted-syntax
  return d.toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toFixed();
}
