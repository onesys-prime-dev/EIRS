import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { get, type DraftRow, type InvoiceRow, type Page } from '../api';
import { Button, Card, ErrorBox, Field, PageTitle, Select, formatDateTime } from '../components/ui';
import { useCan } from '../session';

const noFilter = { from: '', to: '', serial: '', status: '' };

export function InvoicesPage() {
  const can = useCan();
  const navigate = useNavigate();
  const [form, setForm] = useState(noFilter);
  const [filter, setFilter] = useState(noFilter);
  const list = useInfiniteQuery({
    queryKey: ['invoices', filter],
    queryFn: ({ pageParam }) => {
      const q = new URLSearchParams({ limit: '50' });
      for (const [k, v] of Object.entries(filter)) if (v) q.set(k, v);
      if (pageParam) q.set('cursor', pageParam);
      return get<Page<InvoiceRow>>(`/api/invoices?${q.toString()}`);
    },
    initialPageParam: '',
    getNextPageParam: (p) => p.nextCursor,
  });
  const drafts = useQuery({
    queryKey: ['drafts'],
    queryFn: () => get<DraftRow[]>('/api/drafts'),
    enabled: can('invoice.create'),
  });
  const rows = list.data?.pages.flatMap((p) => p.items);
  const set = (k: keyof typeof noFilter, v: string) => setForm((f) => ({ ...f, [k]: v }));

  return (
    <>
      <PageTitle
        actions={
          can('invoice.create') && (
            <Button onClick={() => void navigate('/invoices/new')}>New invoice</Button>
          )
        }
      >
        Invoices
      </PageTitle>

      {Boolean(drafts.data?.length) && (
        <Card className="mb-4">
          <h2 className="mb-2 font-semibold">Drafts not yet issued</h2>
          <ul className="text-sm">
            {drafts.data!.map((d) => (
              <li key={d.id} className="flex gap-4 border-t border-slate-100 py-1">
                <Link className="text-blue-700 underline" to={`/drafts/${d.id}`}>
                  {d.buyer ?? 'Walk-in buyer'}
                </Link>
                <span className="text-slate-500">
                  {d.lines} line(s), saved {formatDateTime(d.updatedAt)}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}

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
          value={form.from}
          onChange={(e) => set('from', e.target.value)}
        />
        <Field label="To" type="date" value={form.to} onChange={(e) => set('to', e.target.value)} />
        <Field
          label="Number contains"
          value={form.serial}
          onChange={(e) => set('serial', e.target.value)}
        />
        <Select label="Status" value={form.status} onChange={(e) => set('status', e.target.value)}>
          <option value="">All</option>
          <option value="issued">Issued</option>
          <option value="cancelled">Cancelled</option>
        </Select>
        <Button type="submit">Show</Button>
      </form>

      <ErrorBox error={list.error ?? drafts.error} />
      <Card>
        <table className="w-full text-left text-sm">
          <thead className="text-slate-500">
            <tr>
              <th className="py-1">Number</th>
              <th>Issued</th>
              <th>Buyer</th>
              <th className="text-right">Total (₱)</th>
              <th className="pl-4">Status</th>
            </tr>
          </thead>
          <tbody>
            {rows?.map((i) => (
              <tr key={i.id} className="border-t border-slate-100">
                <td className="py-2 font-mono">
                  <Link className="text-blue-700 underline" to={`/invoices/${i.id}`}>
                    {i.serialNo}
                  </Link>
                </td>
                <td>{formatDateTime(i.issuedAt)}</td>
                <td>{i.buyerName ?? 'Walk-in'}</td>
                <td className="text-right font-mono">{i.totalAmountDue}</td>
                <td className="pl-4">{i.status === 'issued' ? 'Issued' : 'Cancelled'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows?.length === 0 && <p className="py-2 text-sm text-slate-500">No invoices found.</p>}
        {list.hasNextPage && (
          <Button variant="secondary" onClick={() => void list.fetchNextPage()}>
            Show more
          </Button>
        )}
      </Card>
    </>
  );
}
