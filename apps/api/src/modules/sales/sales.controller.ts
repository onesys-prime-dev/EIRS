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
import { salesBuckets, view } from './summary.js';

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
    const { buckets, totals } = await salesBuckets(
      this.tdb.get(),
      { companyId: company, start, end, branchId: branch },
      (day) => (q.period === 'month' ? day.slice(0, 7) : day),
    );
    return {
      rows: [...buckets].sort(([a], [b]) => a.localeCompare(b)).map(([k, b]) => view(k, b)),
      totals: view('total', totals),
    };
  }
}
