import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useParams } from 'react-router';
import { DISCOUNT_CATEGORY_NAMES } from '@eirs/shared';
import { get, post, type Invoice } from '../api';
import {
  Button,
  Card,
  Dialog,
  ErrorBox,
  Field,
  Notice,
  PageTitle,
  formatDateTime,
} from '../components/ui';
import { useCan } from '../session';

function EmailDialog({ id, open, onClose }: { id: string; open: boolean; onClose: () => void }) {
  const [to, setTo] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const close = () => {
    setTo('');
    setError(null);
    setSent(false);
    onClose();
  };
  return (
    <Dialog open={open} title="Email this invoice" onClose={close}>
      <form
        className="grid gap-3"
        onSubmit={(ev) => {
          ev.preventDefault();
          setBusy(true);
          setError(null);
          setSent(false);
          post(`/api/invoices/${id}/email`, { to })
            .then(() => setSent(true))
            .catch(setError)
            .finally(() => setBusy(false));
        }}
      >
        <Field
          label="Send the PDF to"
          type="email"
          required
          value={to}
          onChange={(e) => setTo(e.target.value)}
        />
        {sent && <Notice>Sent.</Notice>}
        <ErrorBox error={error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={close}>
            Close
          </Button>
          <Button type="submit" disabled={busy}>
            Send
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function CancelDialog({ id, open, onClose }: { id: string; open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const close = () => {
    setReason('');
    setError(null);
    onClose();
  };
  return (
    <Dialog open={open} title="Cancel this invoice?" onClose={close}>
      <form
        className="grid gap-3"
        onSubmit={(ev) => {
          ev.preventDefault();
          setBusy(true);
          setError(null);
          post(`/api/invoices/${id}/cancel`, { reason })
            .then(async () => {
              await qc.invalidateQueries({ queryKey: ['invoice', id] });
              await qc.invalidateQueries({ queryKey: ['invoices'] });
              close();
            })
            .catch(setError)
            .finally(() => setBusy(false));
        }}
      >
        <p className="text-sm">
          The number stays used and the invoice stays on record, marked cancelled. This cannot be
          undone.
        </p>
        <Field label="Reason" required value={reason} onChange={(e) => setReason(e.target.value)} />
        <ErrorBox error={error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={close}>
            Keep the invoice
          </Button>
          <Button type="submit" variant="danger" disabled={busy}>
            Cancel the invoice
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function InvoiceViewPage() {
  const { id = '' } = useParams();
  const can = useCan();
  const [dialog, setDialog] = useState<'email' | 'cancel' | null>(null);
  const q = useQuery({
    queryKey: ['invoice', id],
    queryFn: () => get<Invoice>(`/api/invoices/${id}`),
  });
  const v = q.data;
  if (!v) return <ErrorBox error={q.error} />;
  const issued = v.status === 'issued';

  return (
    <>
      <PageTitle
        actions={
          <>
            {can('document.download') && v.unchanged && (
              <a
                className="rounded bg-blue-700 px-3 py-2 text-sm font-medium text-white hover:bg-blue-800"
                href={`/api/invoices/${v.id}/pdf`}
                download
              >
                Download PDF
              </a>
            )}
            {can('document.download') && issued && v.unchanged && (
              <Button variant="secondary" onClick={() => setDialog('email')}>
                Email
              </Button>
            )}
            {can('invoice.cancel') && issued && (
              <Button variant="danger" onClick={() => setDialog('cancel')}>
                Cancel invoice
              </Button>
            )}
          </>
        }
      >
        Invoice {v.serialNo}
      </PageTitle>

      {!v.unchanged && (
        <p role="alert" className="mb-3 rounded border border-red-300 bg-red-50 px-3 py-2 text-sm">
          This record does not match what was issued. Do not use it; contact support.
        </p>
      )}
      {v.cancellation && (
        <p role="status" className="mb-3 rounded border border-red-300 bg-red-50 px-3 py-2 text-sm">
          Cancelled {formatDateTime(v.cancellation.cancelledAt)}: {v.cancellation.reason}
        </p>
      )}

      <div className="grid max-w-4xl gap-4">
        <Card className="grid gap-4 text-sm md:grid-cols-2">
          <div>
            <p className="font-semibold">{v.seller.name}</p>
            <p>
              {v.seller.vatRegistered ? 'VAT' : 'Non-VAT'} Reg TIN {v.seller.tin}
            </p>
            <p>{v.seller.address}</p>
            <p className="mt-2 text-slate-500">Issued {formatDateTime(v.issuedAt)}</p>
          </div>
          <div>
            <p className="font-semibold">Sold to {v.buyer.name ?? 'walk-in buyer'}</p>
            <p>{v.buyer.tin ?? ''}</p>
            <p>{v.buyer.address ?? ''}</p>
            {v.notes && <p className="mt-2">Notes: {v.notes}</p>}
          </div>
        </Card>

        <Card>
          <table className="w-full text-left text-sm">
            <thead className="text-slate-500">
              <tr>
                <th className="py-1">Description</th>
                <th className="text-right">Qty</th>
                <th className="pl-2">Unit</th>
                <th className="text-right">Unit price</th>
                <th className="text-right">Discount</th>
                <th className="text-right">Amount</th>
              </tr>
            </thead>
            <tbody>
              {v.lines.map((l) => (
                <tr key={l.lineNo} className="border-t border-slate-100">
                  <td className="py-2">{l.description}</td>
                  <td className="text-right font-mono">{l.qty}</td>
                  <td className="pl-2">{l.unit}</td>
                  <td className="text-right font-mono">{l.unitPrice}</td>
                  <td className="text-right font-mono">{l.discount}</td>
                  <td className="text-right font-mono">{l.total}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <dl className="mt-3 ml-auto grid w-72 grid-cols-2 gap-1 text-sm">
            <dt>VATable sales</dt>
            <dd className="text-right font-mono">{v.totals.vatableSales}</dd>
            <dt>VAT</dt>
            <dd className="text-right font-mono">{v.totals.vatAmount}</dd>
            <dt>VAT-exempt sales</dt>
            <dd className="text-right font-mono">{v.totals.vatExemptSales}</dd>
            <dt>Zero-rated sales</dt>
            <dd className="text-right font-mono">{v.totals.zeroRatedSales}</dd>
            <dt className="font-semibold">Total due (₱)</dt>
            <dd className="text-right font-mono font-semibold">{v.totals.totalDue}</dd>
          </dl>
        </Card>

        {v.claims.length > 0 && (
          <Card>
            <h2 className="mb-2 font-semibold">Special discounts</h2>
            <ul className="text-sm">
              {v.claims.map((c, i) => (
                <li key={i}>
                  {DISCOUNT_CATEGORY_NAMES[c.category]}: {c.holderName}, {c.idType} {c.idNumber},
                  discount {c.discount}
                </li>
              ))}
            </ul>
          </Card>
        )}

        <Card>
          <h2 className="mb-2 font-semibold">BIR e-invoice</h2>
          <ul className="text-sm">
            {v.eisDocuments.map((e) => (
              <li key={e.eisUniqueId}>
                Class {e.transClass}: <span className="font-mono">{e.eisUniqueId}</span>, total{' '}
                {e.total},{' '}
                {!issued ? 'will not be sent' : e.status === 'pending' ? 'not yet sent' : e.status}
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-slate-500">
            Sending to BIR is not built yet. The first PDF download is the original; later copies
            are marked REPRINT.
          </p>
        </Card>
      </div>

      <EmailDialog id={v.id} open={dialog === 'email'} onClose={() => setDialog(null)} />
      <CancelDialog id={v.id} open={dialog === 'cancel'} onClose={() => setDialog(null)} />
    </>
  );
}
