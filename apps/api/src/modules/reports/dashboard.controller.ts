/**
 * The home screen's figures (module 1). Every company role may ask; each part is filled in only
 * if the role may see it.
 */
import { Controller, Get, Inject } from '@nestjs/common';
import { manilaDate } from '@eirs/shared';
import { auth, companyId } from '../../common/context.js';
import { manilaEnd, manilaStart } from '../../common/dates.js';
import { RequirePermission } from '../../common/decorators.js';
import { TenantDb } from '../../common/tenant-db.js';
import { emptyBucket, salesBuckets, view } from '../sales/summary.js';

const DAYS_SHOWN = 14;

@Controller('api/dashboard')
export class DashboardController {
  constructor(@Inject(TenantDb) private readonly tdb: TenantDb) {}

  /** `invoice.view` is the permission every company role has; it also limits a cashier's branch. */
  @Get()
  @RequirePermission('invoice.view')
  async show() {
    const { permissions, branchId } = auth();
    const today = manilaDate();
    const [sales, documents, recent, drafts] = await Promise.all([
      permissions.has('sales.view') ? this.sales(today) : null,
      permissions.has('transmission.view') ? this.documents() : null,
      this.tdb.get().invoice.findMany({
        where: branchId ? { branchId } : {},
        orderBy: [{ issuedAt: 'desc' }, { id: 'desc' }],
        take: 5,
        select: {
          id: true,
          serialNo: true,
          issuedAt: true,
          buyerName: true,
          totalAmountDue: true,
          status: true,
        },
      }),
      permissions.has('invoice.create')
        ? this.tdb.get().invoiceDraft.count({
            where: { status: 'draft', ...(branchId ? { branchId } : {}) },
          })
        : null,
    ]);
    return {
      today,
      sales,
      documents,
      drafts,
      recent: recent.map((r) => ({ ...r, totalAmountDue: r.totalAmountDue.toFixed(2) })),
    };
  }

  private async sales(today: string) {
    const end = manilaEnd(today);
    const monthStart = `${today.slice(0, 7)}-01`;
    const days = Array.from({ length: DAYS_SHOWN }, (_, i) =>
      manilaDate(new Date(manilaStart(today).getTime() - (DAYS_SHOWN - 1 - i) * 86_400_000)),
    );
    const from = monthStart < days[0]! ? monthStart : days[0]!;
    const db = this.tdb.get();
    const [{ buckets }, branches] = await Promise.all([
      salesBuckets(
        db,
        { companyId: companyId(), start: manilaStart(from), end, branchId: null },
        (day, branch) => `${day}|${branch}`,
      ),
      db.branch.findMany({ orderBy: { branchCode: 'asc' } }),
    ]);

    const net = (keep: (day: string, branch: string) => boolean) => {
      const sum = emptyBucket();
      for (const [key, b] of buckets) {
        const [day = '', branch = ''] = key.split('|');
        if (!keep(day, branch)) continue;
        sum.invoiceCount += b.invoiceCount;
        sum.invoiced = sum.invoiced.plus(b.invoiced);
        sum.credited = sum.credited.plus(b.credited);
        sum.vatAmount = sum.vatAmount.plus(b.vatAmount);
      }
      const v = view('', sum);
      return { net: v.net, invoices: v.invoiceCount, vat: v.vatAmount };
    };
    const inMonth = (day: string) => day >= monthStart;
    return {
      today: net((day) => day === today),
      month: net(inMonth),
      branches: branches.map((b) => ({
        id: b.id,
        name: b.name,
        today: net((day, branch) => branch === b.id && day === today).net,
        month: net((day, branch) => branch === b.id && inMonth(day)).net,
      })),
      days: days.map((date) => ({ date, net: net((day) => day === date).net })),
    };
  }

  /** E-documents not yet with BIR. A cancelled document is never sent, so it is not counted. */
  private async documents() {
    const company = companyId();
    const [row] = await this.tdb.get().$queryRaw<{ waiting: unknown; failed: unknown }[]>`
      SELECT COALESCE(SUM(e.status <> 'failed_needs_action'), 0) AS waiting,
             COALESCE(SUM(e.status = 'failed_needs_action'), 0) AS failed
      FROM eis_documents e
      WHERE e.company_id = ${company} AND e.status <> 'registered'
        AND NOT EXISTS (
          SELECT 1 FROM cancellations c
          WHERE c.company_id = e.company_id AND c.document_type = e.document_type
            AND c.document_id = e.document_id)`;
    return { waiting: Number(row?.waiting ?? 0), failed: Number(row?.failed ?? 0) };
  }
}
