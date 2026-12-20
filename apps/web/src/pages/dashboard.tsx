import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { get, type Dashboard, type DashboardDay } from '../api';
import { roleName } from '../components/Layout';
import { Card, ErrorBox, PageTitle, formatDateTime } from '../components/ui';
import { useMe } from '../session';

/** For display only: the amounts themselves are worked out by the server. */
const peso = (v: string) =>
  `₱${Number(v).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const shortDay = new Intl.DateTimeFormat('en-PH', {
  timeZone: 'Asia/Manila',
  month: 'short',
  day: 'numeric',
});
const dayName = (date: string) => shortDay.format(new Date(`${date}T12:00:00+08:00`));

function Tile({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <Card>
      <p className="text-sm text-slate-500">{label}</p>
      <p className="mt-1 text-2xl font-semibold">{value}</p>
      {note && <p className="mt-1 text-xs text-slate-500">{note}</p>}
    </Card>
  );
}

const PLOT = 144;

/**
 * One column per day. A single series, so no legend: the heading names it. The value shows on
 * hover or keyboard focus, and the same figures are in the table below.
 */
function DailyChart({ days }: { days: DashboardDay[] }) {
  const [active, setActive] = useState<number | null>(null);
  const values = days.map((d) => Number(d.net));
  const top = Math.max(0, ...values);
  const bottom = Math.min(0, ...values);
  const span = top - bottom || 1;
  const zero = (top / span) * PLOT;
  const shown = active === null ? null : days[active];

  return (
    <Card className="mb-4">
      <h2 className="font-semibold">Net sales, last {days.length} days</h2>
      <p className="mb-2 h-5 text-sm text-slate-600" aria-live="polite">
        {shown
          ? `${dayName(shown.date)}: ${peso(shown.net)}`
          : top > 0
            ? `Highest day: ${peso(top.toFixed(2))}`
            : 'No sales yet.'}
      </p>
      <div className="flex gap-0.5" style={{ height: PLOT }} onMouseLeave={() => setActive(null)}>
        {days.map((d, i) => {
          const v = values[i]!;
          const height = v === 0 ? 0 : Math.max(2, (Math.abs(v) / span) * PLOT);
          return (
            <div
              key={d.date}
              tabIndex={0}
              role="img"
              aria-label={`${dayName(d.date)}: ${peso(d.net)}`}
              className={`relative flex-1 rounded focus:outline-2 focus:outline-blue-600 ${active === i ? 'bg-slate-100' : ''}`}
              onMouseEnter={() => setActive(i)}
              onFocus={() => setActive(i)}
              onBlur={() => setActive(null)}
            >
              {/* The baseline, hairline and recessive. */}
              <div className="absolute inset-x-0 border-t border-[#e7e7e7]" style={{ top: zero }} />
              <div
                className={`absolute left-1/2 w-full max-w-6 -translate-x-1/2 bg-[#257de0] ${v >= 0 ? 'rounded-t' : 'rounded-b'}`}
                style={{ height, top: v >= 0 ? zero - height : zero }}
              />
            </div>
          );
        })}
      </div>
      <div className="mt-1 flex justify-between text-xs text-slate-500">
        <span>{dayName(days[0]!.date)}</span>
        <span>{dayName(days[days.length - 1]!.date)}</span>
      </div>
      <details className="mt-2 text-sm">
        <summary className="cursor-pointer text-blue-700">Show as a table</summary>
        <table className="mt-2 w-full max-w-xs text-right">
          <thead className="text-slate-500">
            <tr>
              <th className="text-left">Day</th>
              <th>Net sales</th>
            </tr>
          </thead>
          <tbody>
            {days.map((d) => (
              <tr key={d.date} className="border-t border-slate-100">
                <td className="text-left">{dayName(d.date)}</td>
                <td className="font-mono">{peso(d.net)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </Card>
  );
}

export function DashboardPage() {
  const me = useMe();
  const company = me.data?.memberships.find((x) => x.companyId === me.data?.activeCompanyId);
  const q = useQuery({ queryKey: ['dashboard'], queryFn: () => get<Dashboard>('/api/dashboard') });
  const d = q.data;

  return (
    <>
      <PageTitle>Home</PageTitle>
      <p className="mb-4 text-sm text-slate-600">
        Signed in to <strong>{company?.companyName}</strong> as {roleName(me.data?.role)}.
      </p>
      <ErrorBox error={q.error} />
      {d && (
        <>
          <div className="mb-4 grid grid-cols-2 gap-4 lg:grid-cols-4">
            {d.sales && (
              <>
                <Tile
                  label="Net sales today"
                  value={peso(d.sales.today.net)}
                  note={`${d.sales.today.invoices} invoice(s)`}
                />
                <Tile
                  label="Net sales this month"
                  value={peso(d.sales.month.net)}
                  note={`${d.sales.month.invoices} invoice(s) · VAT ${peso(d.sales.month.vat)}`}
                />
              </>
            )}
            {d.documents && (
              <>
                <Tile
                  label="Waiting for BIR"
                  value={String(d.documents.waiting)}
                  note="Sent to BIR automatically"
                />
                <Tile label="Failed sends" value={String(d.documents.failed)} />
              </>
            )}
            {d.drafts !== null && <Tile label="Unfinished drafts" value={String(d.drafts)} />}
          </div>

          {d.sales && <DailyChart days={d.sales.days} />}

          {d.sales && d.sales.branches.length > 1 && (
            <Card className="mb-4">
              <h2 className="mb-2 font-semibold">By branch</h2>
              <table className="w-full text-right text-sm">
                <thead className="text-slate-500">
                  <tr>
                    <th className="py-1 text-left">Branch</th>
                    <th>Today</th>
                    <th>This month</th>
                  </tr>
                </thead>
                <tbody>
                  {d.sales.branches.map((b) => (
                    <tr key={b.id} className="border-t border-slate-100">
                      <td className="py-1 text-left">{b.name}</td>
                      <td className="font-mono">{peso(b.today)}</td>
                      <td className="font-mono">{peso(b.month)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}

          <Card>
            <h2 className="mb-2 font-semibold">Latest invoices</h2>
            <table className="w-full text-left text-sm">
              <tbody>
                {d.recent.map((r) => (
                  <tr key={r.id} className="border-t border-slate-100">
                    <td className="py-2 font-mono">
                      <Link className="text-blue-700 underline" to={`/invoices/${r.id}`}>
                        {r.serialNo}
                      </Link>
                    </td>
                    <td>{formatDateTime(r.issuedAt)}</td>
                    <td>{r.buyerName ?? 'Walk-in'}</td>
                    <td className="text-right font-mono">{peso(r.totalAmountDue)}</td>
                    <td className="pl-4">{r.status === 'issued' ? 'Issued' : 'Cancelled'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {d.recent.length === 0 && <p className="text-sm text-slate-500">No invoices yet.</p>}
          </Card>
        </>
      )}
    </>
  );
}
