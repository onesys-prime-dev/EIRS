import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import {
  get,
  post,
  type Invoice,
  type Memo,
  type MemoPreview,
  type MemoRow,
  type Page,
} from '../api';
import { CancelDialog } from '../components/cancel-dialog';
import {
  Button,
  Card,
  ConfirmDialog,
  ErrorBox,
  Field,
  Notice,
  PageTitle,
  Select,
  formatDateTime,
} from '../components/ui';
import { useCan } from '../session';
import { transmissionLabel } from '../transmission';

export function MemosPage() {
  const list = useInfiniteQuery({
    queryKey: ['memos'],
    queryFn: ({ pageParam }) =>
      get<Page<MemoRow>>(`/api/memos?limit=50${pageParam ? `&cursor=${pageParam}` : ''}`),
    initialPageParam: '',
    getNextPageParam: (p) => p.nextCursor,
  });
  const rows = list.data?.pages.flatMap((p) => p.items);
  return (
    <>
      <PageTitle>Credit memos</PageTitle>
      <p className="mb-3 text-sm text-slate-600">
        To issue a credit memo, open the invoice it credits and choose “Credit memo”.
      </p>
      <ErrorBox error={list.error} />
      <Card>
        <table className="w-full text-left text-sm">
          <thead className="text-slate-500">
            <tr>
              <th className="py-1">Number</th>
              <th>Issued</th>
              <th>Invoice</th>
              <th>Buyer</th>
              <th className="text-right">Credit (₱)</th>
              <th className="pl-4">Status</th>
            </tr>
          </thead>
          <tbody>
            {rows?.map((m) => (
              <tr key={m.id} className="border-t border-slate-100">
                <td className="py-2 font-mono">
                  <Link className="text-blue-700 underline" to={`/memos/${m.id}`}>
                    {m.serialNo}
                  </Link>
                </td>
                <td>{formatDateTime(m.issuedAt)}</td>
                <td className="font-mono">
                  <Link className="text-blue-700 underline" to={`/invoices/${m.invoiceId}`}>
                    {m.invoiceSerialNo}
                  </Link>
                </td>
                <td>{m.buyerName ?? 'Walk-in'}</td>
                <td className="text-right font-mono">{m.total}</td>
                <td className="pl-4">{m.status === 'issued' ? 'Issued' : 'Cancelled'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows?.length === 0 && <p className="py-2 text-sm text-slate-500">No credit memos yet.</p>}
        {list.hasNextPage && (
          <Button variant="secondary" onClick={() => void list.fetchNextPage()}>
            Show more
          </Button>
        )}
      </Card>
    </>
  );
}

export function MemoViewPage() {
  const { id = '' } = useParams();
  const can = useCan();
  const [cancelling, setCancelling] = useState(false);
  const q = useQuery({ queryKey: ['memo', id], queryFn: () => get<Memo>(`/api/memos/${id}`) });
  const m = q.data;
  if (!m) return <ErrorBox error={q.error} />;
  const issued = m.status === 'issued';

  return (
    <>
      <PageTitle
        actions={
          <>
            {can('document.download') && m.unchanged && (
              <a
                className="rounded bg-blue-700 px-3 py-2 text-sm font-medium text-white hover:bg-blue-800"
                href={`/api/memos/${m.id}/pdf`}
                download
              >
                Download PDF
              </a>
            )}
            {can('invoice.cancel') && issued && (
              <Button variant="danger" onClick={() => setCancelling(true)}>
                Cancel memo
              </Button>
            )}
          </>
        }
      >
        Credit memo {m.serialNo}
      </PageTitle>

      {!m.unchanged && (
        <p role="alert" className="mb-3 rounded border border-red-300 bg-red-50 px-3 py-2 text-sm">
          This record does not match what was issued. Do not use it; contact support.
        </p>
      )}
      {m.cancellation && (
        <p role="status" className="mb-3 rounded border border-red-300 bg-red-50 px-3 py-2 text-sm">
          Cancelled {formatDateTime(m.cancellation.cancelledAt)}: {m.cancellation.reason}
        </p>
      )}

      <div className="grid max-w-4xl gap-4">
        <Card className="text-sm">
          <p>
            Credit to invoice{' '}
            <Link className="text-blue-700 underline" to={`/invoices/${m.invoice.id}`}>
              {m.invoice.serialNo}
            </Link>
            , {m.invoice.buyerName ?? 'walk-in buyer'}
          </p>
          <p>
            Reason: {m.reasonLabel}. {m.reason}
          </p>
          <p className="text-slate-500">Issued {formatDateTime(m.issuedAt)}</p>
        </Card>
        <Card>
          <table className="w-full text-left text-sm">
            <thead className="text-slate-500">
              <tr>
                <th className="py-1">Description</th>
                <th className="text-right">Returned</th>
                <th className="pl-2">Unit</th>
                <th className="text-right">Credit</th>
              </tr>
            </thead>
            <tbody>
              {m.lines.map((l) => (
                <tr key={l.lineNo} className="border-t border-slate-100">
                  <td className="py-2">{l.description}</td>
                  <td className="text-right font-mono">{l.qty === '0' ? '—' : l.qty}</td>
                  <td className="pl-2">{l.unit}</td>
                  <td className="text-right font-mono">{l.total}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <dl className="mt-3 ml-auto grid w-72 grid-cols-2 gap-1 text-sm">
            <dt>VATable sales</dt>
            <dd className="text-right font-mono">{m.totals.vatableSales}</dd>
            <dt>VAT</dt>
            <dd className="text-right font-mono">{m.totals.vatAmount}</dd>
            <dt>VAT-exempt sales</dt>
            <dd className="text-right font-mono">{m.totals.vatExemptSales}</dd>
            <dt>Zero-rated sales</dt>
            <dd className="text-right font-mono">{m.totals.zeroRatedSales}</dd>
            <dt className="font-semibold">Total credit (₱)</dt>
            <dd className="text-right font-mono font-semibold">{m.totals.total}</dd>
          </dl>
        </Card>
        <Card>
          <h2 className="mb-2 font-semibold">BIR e-invoice</h2>
          <ul className="text-sm">
            {m.eisDocuments.map((e) => (
              <li key={e.eisUniqueId}>
                Class {e.transClass}: <span className="font-mono">{e.eisUniqueId}</span>,{' '}
                {!issued && e.status === 'pending'
                  ? 'cancelled, will not be sent'
                  : transmissionLabel(e.status)}
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <CancelDialog
        what="credit memo"
        url={`/api/memos/${m.id}/cancel`}
        refresh={[['memo', id], ['memos'], ['invoice', m.invoice.id]]}
        open={cancelling}
        onClose={() => setCancelling(false)}
      />
    </>
  );
}

const REASONS = [
  ['RETURN', 'Goods returned'],
  ['PRICE_ADJUSTMENT', 'Price adjustment'],
  ['ERROR', 'Error on the invoice'],
] as const;

type Entry = { qty: string; amount: string };
const none: Entry = { qty: '', amount: '' };

/** `/invoices/:id/memo`: choose what to take back or off, see the total, then issue. */
export function NewMemoPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [reasonCode, setReasonCode] = useState<string>('RETURN');
  const [reason, setReason] = useState('');
  const [entries, setEntries] = useState<Record<number, Entry>>({});
  const [confirm, setConfirm] = useState(false);
  const invoice = useQuery({
    queryKey: ['invoice', id],
    queryFn: () => get<Invoice>(`/api/invoices/${id}`),
  });

  const lines = Object.entries(entries).flatMap<
    { lineNo: number; qty: string } | { lineNo: number; amount: string }
  >(([n, e]) => {
    if (e.qty.trim()) return [{ lineNo: Number(n), qty: e.qty.trim() }];
    if (e.amount.trim()) return [{ lineNo: Number(n), amount: e.amount.trim() }];
    return [];
  });
  const preview = useQuery({
    queryKey: ['memo-preview', id, JSON.stringify(lines)],
    queryFn: () => post<MemoPreview>(`/api/invoices/${id}/memos/preview`, { lines }),
    enabled: lines.length > 0,
    gcTime: 0,
  });

  const v = invoice.data;
  if (!v) return <ErrorBox error={invoice.error} />;
  if (v.status !== 'issued') return <Notice>This invoice is cancelled.</Notice>;
  const totals = lines.length > 0 ? preview.data?.totals : undefined;
  const set = (lineNo: number, part: Partial<Entry>) =>
    setEntries((all) => ({ ...all, [lineNo]: { ...none, ...all[lineNo], ...part } }));

  return (
    <>
      <PageTitle>Credit memo for invoice {v.serialNo}</PageTitle>
      <div className="grid max-w-4xl gap-4">
        <Card className="grid gap-3 md:grid-cols-2">
          <Select label="Reason" value={reasonCode} onChange={(e) => setReasonCode(e.target.value)}>
            {REASONS.map(([code, label]) => (
              <option key={code} value={code}>
                {label}
              </option>
            ))}
          </Select>
          <Field
            label="Details (printed)"
            value={reason}
            maxLength={500}
            onChange={(e) => setReason(e.target.value)}
          />
        </Card>
        <Card className="grid gap-3">
          <p className="text-sm">
            For each line, enter the quantity returned, or an amount to take off. Leave both empty
            to leave the line alone.
          </p>
          {v.lines.map((l) => (
            <div
              key={l.lineNo}
              className="grid gap-2 border-t border-slate-100 pt-2 md:grid-cols-3"
            >
              <div className="text-sm">
                <p className="font-medium">{l.description}</p>
                <p className="text-slate-500">
                  Left to credit: {l.remainingQty} {l.unit}, ₱{l.remainingTotal}
                </p>
              </div>
              <Field
                label="Quantity returned"
                inputMode="decimal"
                disabled={l.remainingTotal === '0.00' || Boolean(entries[l.lineNo]?.amount)}
                value={entries[l.lineNo]?.qty ?? ''}
                onChange={(e) => set(l.lineNo, { qty: e.target.value })}
              />
              <Field
                label="Or amount off (₱)"
                inputMode="decimal"
                disabled={l.remainingTotal === '0.00' || Boolean(entries[l.lineNo]?.qty)}
                value={entries[l.lineNo]?.amount ?? ''}
                onChange={(e) => set(l.lineNo, { amount: e.target.value })}
              />
            </div>
          ))}
        </Card>
        <Card>
          <ErrorBox error={lines.length > 0 ? preview.error : null} />
          <dl className="ml-auto grid w-72 grid-cols-2 gap-1 text-sm">
            <dt>VATable sales</dt>
            <dd className="text-right font-mono">{totals?.vatableSales ?? '—'}</dd>
            <dt>VAT</dt>
            <dd className="text-right font-mono">{totals?.vatAmount ?? '—'}</dd>
            <dt>VAT-exempt sales</dt>
            <dd className="text-right font-mono">{totals?.vatExemptSales ?? '—'}</dd>
            <dt>Zero-rated sales</dt>
            <dd className="text-right font-mono">{totals?.zeroRatedSales ?? '—'}</dd>
            <dt className="text-lg font-semibold">Total credit (₱)</dt>
            <dd className="text-right font-mono text-lg font-semibold">
              {totals?.totalAmount ?? '—'}
            </dd>
          </dl>
        </Card>
        <div>
          <Button disabled={!totals || !reason.trim()} onClick={() => setConfirm(true)}>
            Issue credit memo
          </Button>
        </div>
      </div>
      <ConfirmDialog
        open={confirm}
        title="Issue this credit memo?"
        message={`Total credit ₱${totals?.totalAmount ?? ''} against invoice ${v.serialNo}. The next number is used, and an issued memo cannot be changed.`}
        confirmLabel="Issue credit memo"
        onClose={() => setConfirm(false)}
        onConfirm={async () => {
          const r = await post<{ memoId?: string; pending?: boolean }>(
            `/api/invoices/${id}/memos`,
            {
              reasonCode,
              reason,
              lines,
              expectedTotal: totals?.totalAmount,
            },
          );
          await qc.invalidateQueries({ queryKey: ['memos'] });
          await qc.invalidateQueries({ queryKey: ['invoice', id] });
          // Held for a second approval: nothing is issued yet.
          void navigate(r.memoId ? `/memos/${r.memoId}` : '/approvals', { replace: true });
        }}
      />
    </>
  );
}
