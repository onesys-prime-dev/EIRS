import { Dec, Money, parseQty, parseRate } from '@eirs/shared';
import {
  TaxInputError,
  type Claim,
  type ClaimResult,
  type DiscountRule,
  type LineResult,
  type TaxInput,
  type TaxLine,
  type TaxResult,
} from './types.js';

type D = ReturnType<typeof parseQty>;

const ZERO = new Dec(0);
const ONE = new Dec(1);
const round = (d: D): D => d.toDecimalPlaces(2, Dec.ROUND_HALF_UP);
const money = (d: D): string => Money.round(d).toString();
const sum = (xs: D[]): D => xs.reduce((a, b) => a.plus(b), ZERO);

/** One part of a line: the claimant's share under one claim, or the rest. */
interface Portion {
  gross: D;
  regularDiscount: D;
  specialDiscount: D;
  vatRemoved: D;
  vatable: D;
  vat: D;
  exempt: D;
  zeroRated: D;
  total: D;
}

const emptyPortion = (gross: D): Portion => ({
  gross,
  regularDiscount: ZERO,
  specialDiscount: ZERO,
  vatRemoved: ZERO,
  vatable: ZERO,
  vat: ZERO,
  exempt: ZERO,
  zeroRated: ZERO,
  total: ZERO,
});

interface LineCtx {
  vatRate: D;
  /** VAT applies to this line (VAT-registered seller and a VATable item). */
  vatable: boolean;
  priceIncludesVat: boolean;
  zeroRated: boolean;
}

/** A sale with no special discount: the price less the promo, then VAT by the item's class. */
function plainPortion(ctx: LineCtx, gross: D, promo: D): Portion {
  const p = emptyPortion(gross);
  p.regularDiscount = promo;
  const net = gross.minus(promo);
  if (ctx.zeroRated) {
    p.zeroRated = net;
  } else if (!ctx.vatable) {
    p.exempt = net;
  } else if (ctx.priceIncludesVat) {
    // The customer pays the inclusive price exactly: VAT is the difference.
    p.vatable = round(net.div(ONE.plus(ctx.vatRate)));
    p.vat = net.minus(p.vatable);
  } else {
    p.vatable = net;
    p.vat = round(net.times(ctx.vatRate));
  }
  p.total = p.vatable.plus(p.vat).plus(p.exempt).plus(p.zeroRated);
  return p;
}

/** The claimant's share with the special discount (discount base is the VAT-exclusive amount). */
function claimPortion(ctx: LineCtx, gross: D, rule: DiscountRule, capLeft: D | null): Portion {
  const p = emptyPortion(gross);
  const inclusive = ctx.vatable && ctx.priceIncludesVat;
  const base = inclusive ? round(gross.div(ONE.plus(ctx.vatRate))) : gross;
  let discount = round(base.times(parseRate(rule.rate)));
  if (capLeft !== null && discount.gt(capLeft)) discount = capLeft;
  p.specialDiscount = discount;
  const net = base.minus(discount);

  if (ctx.zeroRated) {
    p.zeroRated = net;
  } else if (!ctx.vatable || rule.vatExempt) {
    p.exempt = net;
  } else if (inclusive) {
    // VAT stays (athletes, groceries): the price drops by the discount plus its VAT, so a
    // zero discount (cap used up) leaves the price exactly as it was.
    p.vatable = net;
    p.vat = gross.minus(round(discount.times(ONE.plus(ctx.vatRate)))).minus(net);
  } else {
    p.vatable = net;
    p.vat = round(net.times(ctx.vatRate));
  }
  p.total = p.vatable.plus(p.vat).plus(p.exempt).plus(p.zeroRated);
  // Inclusive prices: whatever of the price is neither discount nor payable is removed VAT.
  if (inclusive) p.vatRemoved = gross.minus(discount).minus(p.total);
  return p;
}

interface ParsedLine {
  line: TaxLine;
  lineNo: number;
  gross: D;
  promo: D;
  ctx: LineCtx;
}

function parseLine(line: TaxLine, i: number, vatRegistered: boolean, vatRate: D): ParsedLine {
  const lineNo = i + 1;
  const qty = parseQty(line.qty);
  const price = parseQty(line.unitPrice);
  if (qty.lte(0)) throw new TaxInputError(`Line ${lineNo}: quantity must be above zero`);
  if (price.isNegative() && !price.isZero()) {
    throw new TaxInputError(`Line ${lineNo}: price cannot be negative`);
  }
  const gross = round(qty.times(price));
  if (gross.gt('9999999999999.99')) throw new TaxInputError(`Line ${lineNo}: amount too large`);
  const promo = line.lineDiscount === undefined ? ZERO : Money.parse(line.lineDiscount).decimal;
  if (promo.isNegative() && !promo.isZero()) {
    throw new TaxInputError(`Line ${lineNo}: discount cannot be negative`);
  }
  if (promo.gt(gross)) throw new TaxInputError(`Line ${lineNo}: discount is above the amount`);
  const zeroRated = vatRegistered && line.taxType === 'ZERO_RATED';
  return {
    line,
    lineNo,
    gross,
    promo,
    ctx: {
      vatRate,
      vatable: vatRegistered && line.taxType === 'VATABLE',
      priceIncludesVat: line.priceIncludesVat,
      zeroRated,
    },
  };
}

function checkClaims(claims: readonly Claim[], lineCount: number): void {
  for (const c of claims) {
    if (c.lineNos.length === 0) throw new TaxInputError('A claim must cover at least one line');
    if (new Set(c.lineNos).size !== c.lineNos.length) {
      throw new TaxInputError('A claim lists a line twice');
    }
    for (const n of c.lineNos) {
      if (!Number.isInteger(n) || n < 1 || n > lineCount) {
        throw new TaxInputError(`A claim names line ${n}, which does not exist`);
      }
    }
    if (c.diners !== undefined && (!Number.isInteger(c.diners) || c.diners < 1 || c.diners > 500)) {
      throw new TaxInputError('Diners must be a whole number from 1 to 500');
    }
  }
}

/**
 * Computes a sale (system-design §6.3). Pure: no database, no clock. The same function serves the
 * screen preview and the server's authoritative result.
 */
export function compute(input: TaxInput): TaxResult {
  const vatRate = parseRate(input.vatRate);
  if (input.lines.length === 0) throw new TaxInputError('At least one line is needed');
  if (input.lines.length > 1000) throw new TaxInputError('At most 1000 lines');
  const claims = input.claims ?? [];
  checkClaims(claims, input.lines.length);

  const rules = new Map(input.rules.map((r) => [r.category, r]));
  const claimResults: ClaimResult[] = claims.map((c, claimIndex) => ({
    category: c.category,
    claimIndex,
    gross: '0.00',
    discount: '0.00',
    vatRemoved: '0.00',
    exemptSales: '0.00',
    total: '0.00',
    notApplied: [],
  }));
  const capUsed = claims.map(() => ZERO);
  const claimDiscount = claims.map(() => ZERO);
  const claimVatRemoved = claims.map(() => ZERO);
  const claimGross = claims.map(() => ZERO);
  const claimExempt = claims.map(() => ZERO);
  const claimTotal = claims.map(() => ZERO);

  const lines = input.lines.map((line, i) => {
    const p = parseLine(line, i, input.vatRegistered, vatRate);
    const flags = new Set(line.flags ?? []);

    // Which claims apply to this line, and the share each takes.
    const active: { index: number; rule: DiscountRule; diners: number }[] = [];
    claims.forEach((c, index) => {
      if (!c.lineNos.includes(p.lineNo)) return;
      const rule = rules.get(c.category);
      const skip = (reason: ClaimResult['notApplied'][number]['reason']) =>
        claimResults[index]!.notApplied.push({ lineNo: p.lineNo, reason });
      if (!rule) return void skip('no_rule');
      if (!flags.has(rule.eligibleFlag)) return void skip('not_eligible');
      if (rule.excludedFlags.some((f) => flags.has(f))) return void skip('excluded_item');
      active.push({ index, rule, diners: c.diners ?? 1 });
    });

    const shares = sum(active.map((a) => ONE.div(a.diners)));
    if (shares.gt('1.000001')) {
      throw new TaxInputError(
        `Line ${p.lineNo}: the claims cover more than the whole line (one special discount per share)`,
      );
    }

    const portions: Portion[] = [];
    let restGross = p.gross;
    let restPromo = p.promo;
    active.forEach((a, k) => {
      // The last claim takes the rounding remainder when the claims cover the whole line.
      const whole = k === active.length - 1 && shares.gte('0.999999');
      const gross = whole ? restGross : round(p.gross.div(a.diners));
      const promo = whole ? restPromo : round(p.promo.div(a.diners));
      const cap = a.rule.capAmount === null ? null : Money.parse(a.rule.capAmount).decimal;
      const capLeft = cap === null ? null : Dec.max(ZERO, cap.minus(capUsed[a.index]!));
      const special = claimPortion(p.ctx, gross, a.rule, capLeft);
      const plain = plainPortion(p.ctx, gross, promo);
      // Promo or special discount, never both: the lower amount to pay wins (RR 7-2010 §5).
      if (!promo.isZero() && plain.total.lt(special.total)) {
        portions.push(plain);
        claimResults[a.index]!.notApplied.push({ lineNo: p.lineNo, reason: 'promo_better' });
      } else {
        portions.push(special);
        capUsed[a.index] = capUsed[a.index]!.plus(special.specialDiscount);
        claimDiscount[a.index] = claimDiscount[a.index]!.plus(special.specialDiscount);
        claimVatRemoved[a.index] = claimVatRemoved[a.index]!.plus(special.vatRemoved);
        claimGross[a.index] = claimGross[a.index]!.plus(special.gross);
        claimExempt[a.index] = claimExempt[a.index]!.plus(special.exempt);
        claimTotal[a.index] = claimTotal[a.index]!.plus(special.total);
      }
      restGross = restGross.minus(gross);
      restPromo = restPromo.minus(promo);
    });
    if (active.length === 0 || shares.lt('0.999999')) {
      portions.push(plainPortion(p.ctx, restGross, restPromo));
    }

    const add = (k: keyof Portion): D => sum(portions.map((x) => x[k]));
    return {
      lineNo: p.lineNo,
      gross: money(p.gross),
      regularDiscount: money(add('regularDiscount')),
      specialDiscount: money(add('specialDiscount')),
      vatRemoved: money(add('vatRemoved')),
      vatableSales: money(add('vatable')),
      vatAmount: money(add('vat')),
      vatExemptSales: money(add('exempt')),
      zeroRatedSales: money(add('zeroRated')),
      total: money(add('total')),
    } satisfies LineResult;
  });

  claimResults.forEach((r, i) => {
    r.discount = money(claimDiscount[i]!);
    r.vatRemoved = money(claimVatRemoved[i]!);
    r.gross = money(claimGross[i]!);
    r.exemptSales = money(claimExempt[i]!);
    r.total = money(claimTotal[i]!);
  });

  const total = (k: Exclude<keyof LineResult, 'lineNo'>): Money =>
    Money.sum(lines.map((l) => Money.parse(l[k])));
  const totals = {
    gross: total('gross').toString(),
    regularDiscount: total('regularDiscount').toString(),
    specialDiscount: total('specialDiscount').toString(),
    vatRemoved: total('vatRemoved').toString(),
    vatableSales: total('vatableSales').toString(),
    vatAmount: total('vatAmount').toString(),
    vatExemptSales: total('vatExemptSales').toString(),
    zeroRatedSales: total('zeroRatedSales').toString(),
    totalDue: total('total').toString(),
  };
  return {
    lines,
    totals,
    claims: claimResults,
    classTotals: {
      vatable: total('vatableSales').plus(total('vatAmount')).toString(),
      zeroRated: totals.zeroRatedSales,
      exempt: totals.vatExemptSales,
    },
  };
}
