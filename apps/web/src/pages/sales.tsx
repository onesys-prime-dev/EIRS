import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { manilaDate } from '@eirs/shared';
import { get, type Page, type SalesRow, type SalesSummary } from '../api';
import { Button, Card, ErrorBox, Field, PageTitle, Select, formatDateTime } from '../components/ui';

export function SalesPage() {
  const today = manilaDate();
  const start = { from: `${today.slice(0, 7)}-01`, to: today, period: 'day' };
  const [form, setForm] = useState(start);
  const [filter, setFilter] = useState(start);
  const set = (k: keyof typeof start, v: string) => setForm((f) => ({ ...f, [k]: v }));

  const summary = useQuery({
    queryKey: ['sales-summary', filter],
    queryFn: () =>
      get<SalesSummary>(`/api/sales/summary?${new URLSearchParams(filter).toString()}`),
  });
  const list = useInfiniteQuery({
    queryKey: ['sales', filter.from, filter.to],
    queryFn: ({ pageParam }) => {
      const q = new URLSearchParams({ from: filter.from, to: filter.to });
      if (pageParam) q.set('cursor', pageParam);
      return get<Page<SalesRow>>(`/api/sales?${q.toString()}`);
    },
    initialPageParam: '',
    getNextPageParam: (p) => p.nextCursor,
  });
  const rows = list.data?.pages.flatMap((p) => p.items);
  const buckets = summary.data ? [...summary.data.rows, summary.data.totals] : [];

  return (
    <>
      <PageTitle>Sales</PageTitle>
      <form
        className="mb-3 flex flex-wrap items-end gap-2"
        onSubmit={(ev) => {
          ev.preventDefault();
          setFilter(form);
        }}
      >
        <Field
          label="From"
          type="date"
          required
          value={form.from}
          onChange={(e) => set('from', e.target.value)}
        />
        <Field
          label="To"
          type="date"
          required
          value={form.to}
          onChange={(e) => set('to', e.target.value)}
        />
        <Select
          label="Totals by"
          value={form.period}
          onChange={(e) => set('period', e.target.value)}
        >
          <option value="day">Day</option>
          <option value="month">Month</option>
        </Select>
        <Button type="submit">Show</Button>
      </form>
      <ErrorBox error={summary.error ?? list.error} />

      <Card className="mb-4 overflow-x-auto">
        <h2 className="mb-2 font-semibold">Summary (₱)</h2>
        <table className="w-full text-right text-sm">
          <thead className="text-slate-500">
            <tr>
              <th className="py-1 text-left">Period</th>
              <th>Invoices</th>
              <th>Invoiced</th>
              <th>Credit memos</th>
              <th>Net sales</th>
              <th>VATable</th>
              <th>VAT</th>
              <th>Exempt</th>
              <th>Zero-rated</th>
              <th>Cancelled</th>
            </tr>
          </thead>
          <tbody className="font-mono">
            {buckets.map((b) => (
              <tr
                key={b.period}
                className={`border-t border-slate-100 ${b.period === 'total' ? 'font-semibold' : ''}`}
              >
                <td className="py-1 text-left">{b.period === 'total' ? 'Total' : b.period}</td>
                <td>{b.invoiceCount}</td>
                <td>{b.invoiced}</td>
                <td>{b.credited}</td>
                <td>{b.net}</td>
                <td>{b.vatableSales}</td>
                <td>{b.vatAmount}</td>
                <td>{b.vatExemptSales}</td>
                <td>{b.zeroRatedSales}</td>
                <td>{b.cancelledCount}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <Card>
        <h2 className="mb-2 font-semibold">Invoices and credit memos</h2>
        <table className="w-full text-left text-sm">
          <thead className="text-slate-500">
            <tr>
              <th className="py-1">Number</th>
              <th>Date</th>
              <th>Buyer</th>
              <th className="text-right">Amount (₱)</th>
              <th className="pl-4">Status</th>
            </tr>
          </thead>
          <tbody>
            {rows?.map((r) => (
              <tr key={r.id} className="border-t border-slate-100">
                <td className="py-2 font-mono">
                  <Link
                    className="text-blue-700 underline"
                    to={`/${r.kind === 'invoice' ? 'invoices' : 'memos'}/${r.id}`}
                  >
                    {r.serialNo}
                  </Link>
                </td>
                <td>{formatDateTime(r.at)}</td>
                <td>{r.buyerName ?? 'Walk-in'}</td>
                <td className="text-right font-mono">{r.total}</td>
                <td className="pl-4">{r.status === 'issued' ? 'Issued' : 'Cancelled'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows?.length === 0 && (
          <p className="py-2 text-sm text-slate-500">No sales in this period.</p>
        )}
        {list.hasNextPage && (
          <Button variant="secondary" onClick={() => void list.fetchNextPage()}>
            Show more
          </Button>
        )}
      </Card>
    </>
  );
}
