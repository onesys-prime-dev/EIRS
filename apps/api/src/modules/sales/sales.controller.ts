/**
 * Sales views (system-design §7.3): invoices and credit memos together. An invoice counts on the
 * date of the sale, a memo on the date it was issued. Cancelled documents carry no amounts.
 *
 * The queries here are raw SQL, which the company filter does not rewrite: every one names
 * company_id itself.
 */
import { Controller, Get, Inject, Query } from '@nestjs/common';
import { z } from 'zod';
import { AppError, Dec, Money } from '@eirs/shared';
import { companyId } from '../../common/context.js';
import { manilaEnd, manilaStart } from '../../common/dates.js';
import { RequirePermission } from '../../common/decorators.js';
import { TenantDb } from '../../common/tenant-db.js';
import { ZodPipe } from '../../common/zod.pipe.js';

const Range = z.object({
  from: z.iso.date(),
  to: z.iso.date(),
  branchId: z.uuid().optional(),
});
const ListQuery = Range.extend({
  /** "<time>|<id>" of the last row already shown. */
  cursor: z
    .string()
    .regex(/^\d{4}-\d\d-\d\dT[\d:.]{12}Z\|[0-9a-f-]{36}$/)
    .optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
}).strict();
const SummaryQuery = Range.extend({ period: z.enum(['day', 'month']).default('day') }).strict();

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
  status: string;
  docs: bigint;
};

interface Bucket {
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

const emptyBucket = (): Bucket => ({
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

const view = (period: string, b: Bucket) => ({
  period,
  ...b,
  net: b.invoiced.minus(b.credited),
});

/** Longest span answered at once. */
const MAX_DAYS = { day: 366, month: 366 * 5 };

function checkRange(from: string, to: string, maxDays: number): void {
  const days = (manilaEnd(to).getTime() - manilaStart(from).getTime()) / 86_400_000;
  if (days < 1) throw new AppError('VALIDATION_FAILED', 'to', 'The end date is before the start.');
  if (days > maxDays) {
    throw new AppError('VALIDATION_FAILED', 'to', `Choose at most ${maxDays} days.`);
  }
}

@Controller('api/sales')
export class SalesController {
  constructor(@Inject(TenantDb) private readonly tdb: TenantDb) {}

  @Get()
  @RequirePermission('sales.view')
  async list(@Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>) {
    checkRange(q.from, q.to, MAX_DAYS.month);
    const company = companyId();
    const start = manilaStart(q.from);
    const end = manilaEnd(q.to);
    const branch = q.branchId ?? null;
    const [time, id] = q.cursor?.split('|') ?? [];
    const after = time ? new Date(time) : null;
    const afterId = id ?? '';

    type Row = {
      id: string;
      kind: 'invoice' | 'memo';
      serial_no: string;
      at: Date;
      buyer_name: string | null;
      total: unknown;
      status: 'issued' | 'cancelled';
    };
    const rows = await this.tdb.get().$queryRaw<Row[]>`
      SELECT * FROM (
        SELECT id, 'invoice' AS kind, serial_no, sale_at AS at, buyer_name,
               total_amount_due AS total, status
        FROM invoices
        WHERE company_id = ${company} AND sale_at >= ${start} AND sale_at < ${end}
          AND (${branch} IS NULL OR branch_id = ${branch})
        UNION ALL
        SELECT m.id, 'memo', m.serial_no, m.issued_at, i.buyer_name, -m.total_amount, m.status
        FROM memos m
        JOIN invoices i ON i.id = m.invoice_id AND i.company_id = m.company_id
        WHERE m.company_id = ${company} AND m.issued_at >= ${start} AND m.issued_at < ${end}
          AND (${branch} IS NULL OR m.branch_id = ${branch})
      ) s
      WHERE ${after} IS NULL OR s.at < ${after} OR (s.at = ${after} AND s.id < ${afterId})
      ORDER BY s.at DESC, s.id DESC
      LIMIT ${q.limit}`;

    const last = rows.length === q.limit ? rows[rows.length - 1]! : null;
    return {
      items: rows.map((r) => ({
        id: r.id,
        kind: r.kind,
        serialNo: r.serial_no,
        at: r.at,
        buyerName: r.buyer_name,
        total: Money.round(new Dec(String(r.total))),
        status: r.status,
      })),
      nextCursor: last ? `${last.at.toISOString()}|${last.id}` : null,
    };
  }

  @Get('summary')
  @RequirePermission('sales.view')
  async summary(@Query(new ZodPipe(SummaryQuery)) q: z.infer<typeof SummaryQuery>) {
    checkRange(q.from, q.to, MAX_DAYS[q.period]);
    const company = companyId();
    const start = manilaStart(q.from);
    const end = manilaEnd(q.to);
    const branch = q.branchId ?? null;
    const db = this.tdb.get();

    // Grouped by Manila day: stored times are UTC, and Manila is always 8 hours ahead.
    const [invoices, memos] = await Promise.all([
      db.$queryRaw<SumRow[]>`
        SELECT DATE_FORMAT(sale_at + INTERVAL 8 HOUR, '%Y-%m-%d') AS day, status,
               COUNT(*) AS docs, SUM(total_amount_due) AS total,
               SUM(vatable_sales) AS vatable_sales, SUM(vat_amount) AS vat_amount,
               SUM(vat_exempt_sales) AS vat_exempt_sales,
               SUM(zero_rated_sales) AS zero_rated_sales,
               SUM(special_discount) AS special_discount
        FROM invoices
        WHERE company_id = ${company} AND sale_at >= ${start} AND sale_at < ${end}
          AND (${branch} IS NULL OR branch_id = ${branch})
        GROUP BY day, status`,
      db.$queryRaw<SumRow[]>`
        SELECT DATE_FORMAT(issued_at + INTERVAL 8 HOUR, '%Y-%m-%d') AS day, status,
               COUNT(*) AS docs, SUM(total_amount) AS total,
               SUM(vatable_sales) AS vatable_sales, SUM(vat_amount) AS vat_amount,
               SUM(vat_exempt_sales) AS vat_exempt_sales,
               SUM(zero_rated_sales) AS zero_rated_sales,
               SUM(special_discount) AS special_discount
        FROM memos
        WHERE company_id = ${company} AND issued_at >= ${start} AND issued_at < ${end}
          AND (${branch} IS NULL OR branch_id = ${branch})
        GROUP BY day, status`,
    ]);

    const buckets = new Map<string, Bucket>();
    const totals = emptyBucket();
    for (const [kind, rows] of [
      ['invoice', invoices],
      ['memo', memos],
    ] as const) {
      for (const row of rows) {
        const key = q.period === 'month' ? row.day.slice(0, 7) : row.day;
        const bucket = buckets.get(key) ?? emptyBucket();
        buckets.set(key, bucket);
        add(bucket, row, kind);
        add(totals, row, kind);
      }
    }
    return {
      rows: [...buckets].sort(([a], [b]) => a.localeCompare(b)).map(([k, b]) => view(k, b)),
      totals: view('total', totals),
    };
  }
}
