import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { NavLink, useParams } from 'react-router';
import { manilaDate } from '@eirs/shared';
import { download, get, type Branch, type ReportInfo, type ReportResult } from '../api';
import { Button, Card, ErrorBox, Field, PageTitle, Select } from '../components/ui';
import { useCan } from '../session';

/** Thousands separators, for display only. */
const shown = (value: string, type?: string) =>
  type === 'money' && value !== ''
    ? Number(value).toLocaleString('en-PH', { minimumFractionDigits: 2 })
    : value;

/**
 * Short values stay on one line. Long text gets a block of its own width (a table cell ignores a
 * minimum width) and wraps, even inside a long word.
 */
function Value({ text }: { text: string }) {
  return text.length > 24 ? (
    <div className="max-h-24 w-56 overflow-y-auto wrap-anywhere">{text}</div>
  ) : (
    <span className="whitespace-nowrap">{text}</span>
  );
}

export function ReportsPage() {
  const { report = 'sales-summary' } = useParams();
  const list = useQuery({
    queryKey: ['reports'],
    queryFn: () => get<ReportInfo[]>('/api/reports'),
  });
  const info = list.data?.find((r) => r.id === report);

  return (
    <>
      <PageTitle>Reports</PageTitle>
      <ErrorBox error={list.error} />
      <nav aria-label="Reports" className="mb-4 flex flex-wrap gap-2">
        {list.data?.map((r) => (
          <NavLink
            key={r.id}
            to={`/reports/${r.id}`}
            className={`rounded border px-3 py-1 text-sm ${r.id === report ? 'border-blue-700 bg-blue-50 font-medium text-blue-800' : 'border-slate-300 bg-white'}`}
          >
            {r.title}
          </NavLink>
        ))}
      </nav>
      {/* Keyed so that choosing another report starts with a clean slate. */}
      {info && <Report key={info.id} info={info} />}
      {list.data && !info && <p className="text-sm">That report is not available to you.</p>}
    </>
  );
}

function Report({ info }: { info: ReportInfo }) {
  const can = useCan();
  const today = manilaDate();
  const [form, setForm] = useState({
    from: `${today.slice(0, 7)}-01`,
    to: today,
    branchId: '',
    period: 'day',
  });
  /** The filters last asked for; nothing is produced (or logged) until then. */
  const [asked, setAsked] = useState<{ query: string; n: number } | null>(null);
  const [fileError, setFileError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form, v: string) => setForm((f) => ({ ...f, [k]: v }));

  const branches = useQuery({
    queryKey: ['branches'],
    queryFn: () => get<Branch[]>('/api/branches'),
    enabled: info.byBranch,
  });

  const query = () => {
    const q = new URLSearchParams();
    if (info.dated) {
      q.set('from', form.from);
      q.set('to', form.to);
    }
    if (info.byBranch && form.branchId) q.set('branchId', form.branchId);
    if (info.byPeriod) q.set('period', form.period);
    return q.toString();
  };

  const result = useQuery({
    queryKey: ['report', info.id, asked],
    queryFn: () => get<ReportResult>(`/api/reports/${info.id}?${asked!.query}`),
    enabled: asked !== null,
    refetchOnWindowFocus: false,
    staleTime: Infinity,
    gcTime: 0,
  });
  const r = result.data;

  function save(format: 'pdf' | 'xlsx') {
    setBusy(true);
    setFileError(null);
    const q = query();
    download(`/api/reports/${info.id}/file?${q}${q ? '&' : ''}format=${format}`)
      .catch(setFileError)
      .finally(() => setBusy(false));
  }

  return (
    <>
      <form
        className="mb-3 flex flex-wrap items-end gap-2"
        onSubmit={(ev) => {
          ev.preventDefault();
          setAsked({ query: query(), n: (asked?.n ?? 0) + 1 });
        }}
      >
        {info.dated && (
          <>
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
          </>
        )}
        {info.byBranch && (
          <Select
            label="Branch"
            value={form.branchId}
            onChange={(e) => set('branchId', e.target.value)}
          >
            <option value="">All branches</option>
            {branches.data?.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </Select>
        )}
        {info.byPeriod && (
          <Select
            label="Totals by"
            value={form.period}
            onChange={(e) => set('period', e.target.value)}
          >
            <option value="day">Day</option>
            <option value="month">Month</option>
          </Select>
        )}
        <Button type="submit">Show report</Button>
        {can('report.export') && (
          <>
            <Button variant="secondary" disabled={busy} onClick={() => save('pdf')}>
              Download PDF
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => save('xlsx')}>
              Download Excel
            </Button>
          </>
        )}
      </form>
      <ErrorBox error={result.error ?? fileError} />

      {result.isFetching && <p className="text-sm text-slate-500">Preparing…</p>}
      {r && (
        <Card className="overflow-x-auto">
          <h2 className="font-semibold">{r.title}</h2>
          <p className="mb-2 text-sm text-slate-500">
            {r.company.name} · {r.branch}
            {r.period && ` · ${r.period}`} · {r.rowCount} row(s)
            {r.rowCount > r.rows.length &&
              ` (the first ${r.rows.length} are shown; the files have all of them)`}
          </p>
          <table className="w-full text-left text-sm">
            <thead className="text-slate-500">
              <tr>
                {r.columns.map((c) => (
                  <th key={c.key} className={`px-2 py-1 ${c.type ? 'text-right' : ''}`}>
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {[...r.rows, ...(r.totals ? [r.totals] : [])].map((row, i) => (
                <tr
                  key={i}
                  className={`border-t border-slate-100 align-top ${row === r.totals ? 'font-semibold' : ''}`}
                >
                  {r.columns.map((c) => (
                    <td key={c.key} className={`px-2 py-1 ${c.type ? 'text-right font-mono' : ''}`}>
                      <Value text={shown(row[c.key] ?? '', c.type)} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {r.rowCount === 0 && <p className="py-2 text-sm text-slate-500">Nothing to report.</p>}
          {r.notes.map((n) => (
            <p key={n} className="mt-2 text-xs text-slate-500">
              {n}
            </p>
          ))}
        </Card>
      )}
    </>
  );
}
