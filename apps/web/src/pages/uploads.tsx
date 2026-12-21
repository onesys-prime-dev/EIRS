/** Sales files from a POS that cannot call the API: upload, watch, get the result. */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Link } from 'react-router';
import {
  download,
  get,
  uploadFile,
  type DraftOptions,
  type UploadDetail,
  type UploadJob,
} from '../api';
import { Button, Card, ErrorBox, formatDateTime, PageTitle, Select } from '../components/ui';
import { useCan } from '../session';

const COLUMNS: [string, string][] = [
  ['pos_reference', 'Your number for the sale. Rows with the same one make one invoice.'],
  ['product_code', 'The code of a product already set up here.'],
  ['qty', 'How many.'],
  ['sale_date', 'Optional: 2026-12-16 or 2026-12-16 14:30. At most 3 days old.'],
  ['unit_price', 'Optional: when it differs from the product’s price.'],
  ['line_discount', 'Optional: a discount on that row.'],
  ['buyer_name, buyer_address, buyer_tin', 'Optional.'],
  ['expected_total', 'Optional: the sale is refused if the total comes out differently.'],
];

const RESULT = {
  pending: 'Waiting',
  issued: 'Issued',
  duplicate: 'Already issued',
  rejected: 'Refused',
};

const working = (s: UploadJob['status']) => s === 'queued' || s === 'processing';

export function UploadsPage() {
  const qc = useQueryClient();
  const can = useCan();
  const input = useRef<HTMLInputElement>(null);
  const [branchId, setBranchId] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const options = useQuery({
    queryKey: ['upload-options'],
    queryFn: () => get<DraftOptions>('/api/uploads/options'),
  });
  const jobs = useQuery({
    queryKey: ['uploads'],
    queryFn: () => get<UploadJob[]>('/api/uploads'),
    refetchInterval: (q) => (q.state.data?.some((j) => working(j.status)) ? 1500 : false),
  });
  const detail = useQuery({
    queryKey: ['upload', selected],
    queryFn: () => get<UploadDetail>(`/api/uploads/${selected!}`),
    enabled: selected !== null,
    refetchInterval: (q) => (q.state.data && working(q.state.data.status) ? 1500 : false),
  });
  const branches = options.data?.branches ?? [];

  async function send() {
    const file = input.current?.files?.[0];
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const query = new URLSearchParams({
        branchId: branchId || (branches[0]?.id ?? ''),
        filename: file.name,
      });
      const made = await uploadFile<{ id: string }>(`/api/uploads?${query.toString()}`, file);
      input.current!.value = '';
      setSelected(made.id);
      await qc.invalidateQueries({ queryKey: ['uploads'] });
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageTitle>Upload sales</PageTitle>
      <Card className="mb-4">
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(ev) => {
            ev.preventDefault();
            void send();
          }}
        >
          <Select label="Branch" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.branchCode} {b.name}
              </option>
            ))}
          </Select>
          <label className="flex flex-col gap-1 text-sm font-medium">
            File (.xlsx or .csv, up to 10 MB and 5,000 rows)
            <input
              ref={input}
              type="file"
              accept=".xlsx,.csv"
              required
              className="rounded border border-slate-300 px-3 py-1.5 text-sm font-normal"
            />
          </label>
          <Button type="submit" disabled={busy || branches.length === 0}>
            {busy ? 'Sending…' : 'Upload and issue'}
          </Button>
        </form>
        <p className="mt-2 text-sm text-slate-600">
          Each good sale becomes an invoice straight away and cannot be edited. Sales with a Senior
          Citizen, PWD or other special discount are entered on the Invoices screen.
        </p>
        <details className="mt-2 text-sm">
          <summary className="cursor-pointer text-blue-700">Columns of the file</summary>
          <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
            {COLUMNS.map(([name, meaning]) => (
              <div key={name} className="contents">
                <dt className="font-mono">{name}</dt>
                <dd>{meaning}</dd>
              </div>
            ))}
          </dl>
        </details>
      </Card>
      <ErrorBox error={error ?? jobs.error ?? detail.error} />

      <Card className="mb-4 overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="text-slate-500">
            <tr>
              {['Uploaded', 'File', 'State', 'Rows', 'Issued', 'Already issued', 'Refused', ''].map(
                (h) => (
                  <th key={h} className="px-2 py-1">
                    {h}
                  </th>
                ),
              )}
            </tr>
          </thead>
          <tbody>
            {jobs.data?.map((j) => (
              <tr key={j.id} className="border-t border-slate-100">
                <td className="px-2 py-1">{formatDateTime(j.createdAt)}</td>
                <td className="px-2 py-1 break-all">{j.originalName}</td>
                <td className="px-2 py-1">{working(j.status) ? 'Working…' : j.status}</td>
                <td className="px-2 py-1">{j.rowsTotal}</td>
                <td className="px-2 py-1">{working(j.status) ? '—' : j.rowsIssued}</td>
                <td className="px-2 py-1">{working(j.status) ? '—' : j.rowsDuplicate}</td>
                <td className="px-2 py-1">{j.rowsRejected}</td>
                <td className="px-2 py-1">
                  <Button variant="secondary" onClick={() => setSelected(j.id)}>
                    Show
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {jobs.data?.length === 0 && <p className="py-2 text-sm text-slate-500">No uploads yet.</p>}
      </Card>

      {detail.data && (
        <Card className="overflow-x-auto">
          <div className="mb-2 flex items-center justify-between gap-3">
            <h2 className="font-semibold break-all">{detail.data.originalName}</h2>
            <Button
              variant="secondary"
              disabled={working(detail.data.status)}
              onClick={() => void download(`/api/uploads/${detail.data.id}/result`).catch(setError)}
            >
              Download result (Excel)
            </Button>
          </div>
          {detail.data.rowsDuplicate > 0 && (
            <p role="status" className="mb-2 text-sm">
              {detail.data.rowsDuplicate} row(s) were already issued earlier, so nothing new was
              made for them.
            </p>
          )}
          <table className="w-full text-left text-sm">
            <thead className="text-slate-500">
              <tr>
                {['Row', 'POS reference', 'Result', 'Invoice', 'Why not'].map((h) => (
                  <th key={h} className="px-2 py-1">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {detail.data.rows.slice(0, 500).map((r) => (
                <tr key={r.rowNo} className="border-t border-slate-100 align-top">
                  <td className="px-2 py-1">{r.rowNo}</td>
                  <td className="px-2 py-1">{r.posReference}</td>
                  <td className="px-2 py-1">{RESULT[r.status]}</td>
                  <td className="px-2 py-1 whitespace-nowrap">
                    {r.invoiceId && can('invoice.view') ? (
                      <Link className="text-blue-700 underline" to={`/invoices/${r.invoiceId}`}>
                        {r.serialNo}
                      </Link>
                    ) : (
                      (r.serialNo ?? '—')
                    )}
                  </td>
                  <td className="px-2 py-1">{r.errorMessage}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {detail.data.rows.length > 500 && (
            <p className="mt-2 text-sm text-slate-500">
              The first 500 rows are shown; the downloaded result has all of them.
            </p>
          )}
        </Card>
      )}
    </>
  );
}
