/**
 * Sales totals from invoices and credit memos, by Manila day. The Sales screen, the Sales
 * Summary report and the dashboard all count through this.
 *
 * The queries are raw SQL, which the company filter does not rewrite: every one names
 * company_id itself.
 */
import type { TenantClient } from '@eirs/db';
import { Dec, Money } from '@eirs/shared';

type Amount =
  | 'total'
  | 'vatable_sales'
  | 'vat_amount'
  | 'vat_exempt_sales'
  | 'zero_rated_sales'
  | 'special_discount';
/** SUM() of a DECIMAL column comes back as a Decimal. */
type SumRow = Record<Amount, { toString(): string } | null> & {
  day: string;
  branch_id: string;
  status: string;
  docs: bigint;
};

export interface Bucket {
  invoiceCount: number;
  memoCount: number;
  cancelledCount: number;
  invoiced: Money;
  credited: Money;
  vatableSales: Money;
  vatAmount: Money;
  vatExemptSales: Money;
  zeroRatedSales: Money;
  specialDiscount: Money;
}

export const emptyBucket = (): Bucket => ({
  invoiceCount: 0,
  memoCount: 0,
  cancelledCount: 0,
  invoiced: Money.ZERO,
  credited: Money.ZERO,
  vatableSales: Money.ZERO,
  vatAmount: Money.ZERO,
  vatExemptSales: Money.ZERO,
  zeroRatedSales: Money.ZERO,
  specialDiscount: Money.ZERO,
});

function add(bucket: Bucket, row: SumRow, kind: 'invoice' | 'memo'): void {
  const count = Number(row.docs);
  if (row.status === 'cancelled') {
    bucket.cancelledCount += count;
    return;
  }
  const of = (k: Amount) => Money.round(new Dec(row[k]?.toString() ?? '0'));
  // A memo takes away from the period it is issued in.
  const apply = (into: Money, v: Money) => (kind === 'invoice' ? into.plus(v) : into.minus(v));
  if (kind === 'invoice') {
    bucket.invoiceCount += count;
    bucket.invoiced = bucket.invoiced.plus(of('total'));
  } else {
    bucket.memoCount += count;
    bucket.credited = bucket.credited.plus(of('total'));
  }
  bucket.vatableSales = apply(bucket.vatableSales, of('vatable_sales'));
  bucket.vatAmount = apply(bucket.vatAmount, of('vat_amount'));
  bucket.vatExemptSales = apply(bucket.vatExemptSales, of('vat_exempt_sales'));
  bucket.zeroRatedSales = apply(bucket.zeroRatedSales, of('zero_rated_sales'));
  bucket.specialDiscount = apply(bucket.specialDiscount, of('special_discount'));
}

export const view = (period: string, b: Bucket) => ({
  period,
  ...b,
  net: b.invoiced.minus(b.credited),
});

export interface SalesScope {
  companyId: string;
  start: Date;
  end: Date;
  branchId: string | null;
}

/** Adds everything in the scope into one bucket for each key, and into the totals. */
export async function salesBuckets(
  db: Pick<TenantClient, '$queryRaw'>,
  { companyId, start, end, branchId }: SalesScope,
  keyOf: (day: string, branchId: string) => string,
): Promise<{ buckets: Map<string, Bucket>; totals: Bucket }> {
  // Grouped by Manila day: stored times are UTC, and Manila is always 8 hours ahead.
  const [invoices, memos] = await Promise.all([
    db.$queryRaw<SumRow[]>`
      SELECT DATE_FORMAT(sale_at + INTERVAL 8 HOUR, '%Y-%m-%d') AS day, branch_id, status,
             COUNT(*) AS docs, SUM(total_amount_due) AS total,
             SUM(vatable_sales) AS vatable_sales, SUM(vat_amount) AS vat_amount,
             SUM(vat_exempt_sales) AS vat_exempt_sales,
             SUM(zero_rated_sales) AS zero_rated_sales,
             SUM(special_discount) AS special_discount
      FROM invoices
      WHERE company_id = ${companyId} AND sale_at >= ${start} AND sale_at < ${end}
        AND (${branchId} IS NULL OR branch_id = ${branchId})
      GROUP BY day, branch_id, status`,
    db.$queryRaw<SumRow[]>`
      SELECT DATE_FORMAT(issued_at + INTERVAL 8 HOUR, '%Y-%m-%d') AS day, branch_id, status,
             COUNT(*) AS docs, SUM(total_amount) AS total,
             SUM(vatable_sales) AS vatable_sales, SUM(vat_amount) AS vat_amount,
             SUM(vat_exempt_sales) AS vat_exempt_sales,
             SUM(zero_rated_sales) AS zero_rated_sales,
             SUM(special_discount) AS special_discount
      FROM memos
      WHERE company_id = ${companyId} AND issued_at >= ${start} AND issued_at < ${end}
        AND (${branchId} IS NULL OR branch_id = ${branchId})
      GROUP BY day, branch_id, status`,
  ]);

  const buckets = new Map<string, Bucket>();
  const totals = emptyBucket();
  for (const [kind, rows] of [
    ['invoice', invoices],
    ['memo', memos],
  ] as const) {
    for (const row of rows) {
      const key = keyOf(row.day, row.branch_id);
      const bucket = buckets.get(key) ?? emptyBucket();
      buckets.set(key, bucket);
      add(bucket, row, kind);
      add(totals, row, kind);
    }
  }
  return { buckets, totals };
}
