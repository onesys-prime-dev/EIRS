/** What can still be credited on an invoice, after its memos that stand. */
import type { TenantClient } from '@eirs/db';
import { Dec, formatQty, Money } from '@eirs/shared';
import type { LineAmounts } from '@eirs/tax-engine';

interface Amount {
  toString(): string;
}

export interface InvoiceLine {
  id: string;
  qty: Amount;
  lineTotal: Amount;
  vatableAmount: Amount;
  vatAmount: Amount;
  exemptAmount: Amount;
  zeroRatedAmount: Amount;
  lineDiscount: Amount;
  specialDiscount: Amount;
}

export interface Remaining {
  qty: string;
  amounts: LineAmounts;
}

/** Memo item column → invoice item column → the engine's name. */
const COLUMNS = [
  ['lineTotal', 'lineTotal', 'total'],
  ['vatableAmount', 'vatableAmount', 'vatableSales'],
  ['vatAmount', 'vatAmount', 'vatAmount'],
  ['exemptAmount', 'exemptAmount', 'vatExemptSales'],
  ['zeroRatedAmount', 'zeroRatedAmount', 'zeroRatedSales'],
  ['regularDiscount', 'lineDiscount', 'regularDiscount'],
  ['specialDiscount', 'specialDiscount', 'specialDiscount'],
] as const;

export async function remainingByItem(
  db: Pick<TenantClient, 'memoItem'>,
  items: readonly InvoiceLine[],
): Promise<Map<string, Remaining>> {
  const credited = await db.memoItem.findMany({
    where: { invoiceItemId: { in: items.map((i) => i.id) }, memo: { status: 'issued' } },
  });
  return new Map(
    items.map((item) => {
      const rows = credited.filter((c) => c.invoiceItemId === item.id);
      let qty = new Dec(item.qty.toString());
      for (const r of rows) qty = qty.minus(r.qty.toString());
      const amounts = {} as LineAmounts;
      for (const [memoColumn, invoiceColumn, name] of COLUMNS) {
        let left = new Dec(item[invoiceColumn].toString());
        for (const r of rows) left = left.minus(r[memoColumn].toString());
        amounts[name] = Money.round(left).toString();
      }
      return [item.id, { qty: formatQty(qty), amounts }];
    }),
  );
}
