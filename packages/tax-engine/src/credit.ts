/**
 * Credit memo amounts (system-design §7.2). A credit is a share of what the invoice line actually
 * charged, so it follows the rates and discount rules of the sale, never today's.
 *
 * Each share is taken from what is left after earlier memos: crediting a line in pieces adds up
 * exactly to the line, and can never exceed it.
 */
import { Dec, Money, parseQty } from '@eirs/shared';
import { TaxInputError } from './types.js';

/** The money on a line, 2 decimals. `total` is the sum of the four sales amounts. */
export interface LineAmounts {
  total: string;
  vatableSales: string;
  vatAmount: string;
  vatExemptSales: string;
  zeroRatedSales: string;
  regularDiscount: string;
  specialDiscount: string;
}

/** Either goods returned (a quantity) or a price adjustment (an amount). */
export type CreditRequest = { qty: string } | { amount: string };

export interface CreditShare extends LineAmounts {
  /** "0" for a price adjustment. */
  qty: string;
}

const SALES = ['vatableSales', 'vatAmount', 'vatExemptSales', 'zeroRatedSales'] as const;
const DISCOUNTS = ['regularDiscount', 'specialDiscount'] as const;

const ZERO = new Dec(0);
const CENT = new Dec('0.01');
const cents = (d: InstanceType<typeof Dec>) => d.toDecimalPlaces(2, Dec.ROUND_DOWN);
const money = (d: InstanceType<typeof Dec>) => Money.round(d).toString();

export function creditShare(
  remaining: LineAmounts,
  remainingQty: string,
  request: CreditRequest,
): CreditShare {
  const total = Money.parse(remaining.total).decimal;
  const qtyLeft = parseQty(remainingQty);

  let qty = ZERO;
  let amount: InstanceType<typeof Dec>;
  // The part of the line being credited, used for the discounts.
  let part: InstanceType<typeof Dec>;
  let of: InstanceType<typeof Dec>;

  if ('qty' in request) {
    qty = parseQty(request.qty);
    if (qty.lte(0)) throw new TaxInputError('The quantity must be above zero');
    if (qty.gt(qtyLeft)) throw new TaxInputError(`Only ${remainingQty} can still be returned`);
    amount = qty.eq(qtyLeft) ? total : Money.round(total.times(qty).div(qtyLeft)).decimal;
    [part, of] = total.isZero() ? [qty, qtyLeft] : [amount, total];
  } else {
    amount = Money.parse(request.amount).decimal;
    if (amount.lte(0)) throw new TaxInputError('The amount must be above zero');
    if (amount.gt(total)) throw new TaxInputError(`Only ${remaining.total} can still be credited`);
    [part, of] = [amount, total];
  }

  // Split the amount over the sales classes so the parts add up to it exactly: round each down,
  // then give the leftover centavos to the largest fractions that still have room.
  const left = SALES.map((k) => Money.parse(remaining[k]).decimal);
  const exact = left.map((v) => (total.isZero() ? ZERO : v.times(amount).div(total)));
  const shares = exact.map(cents);
  let spare = amount.minus(shares.reduce((a, b) => a.plus(b), ZERO));
  const order = exact
    .map((v, i) => ({ i, fraction: v.minus(shares[i]!) }))
    .sort((a, b) => b.fraction.cmp(a.fraction));
  for (const { i } of order) {
    if (spare.lt(CENT)) break;
    if (shares[i]!.plus(CENT).gt(left[i]!)) continue;
    shares[i] = shares[i]!.plus(CENT);
    spare = spare.minus(CENT);
  }
  if (!spare.isZero()) throw new TaxInputError('The amounts on this line do not add up');

  const out = { qty: qty.toString(), total: money(amount) } as CreditShare;
  SALES.forEach((k, i) => (out[k] = money(shares[i]!)));
  for (const k of DISCOUNTS) {
    const all = Money.parse(remaining[k]).decimal;
    out[k] = money(of.isZero() || part.eq(of) ? all : Dec.min(all, all.times(part).div(of)));
  }
  return out;
}
