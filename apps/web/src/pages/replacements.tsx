import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { get, type ReplacementRow } from '../api';
import { Button, Card, ErrorBox, PageTitle, formatDateTime } from '../components/ui';

/** The reconciliation list: every manual invoice and the e-invoice that replaced it. */
export function ReplacementsPage() {
  const navigate = useNavigate();
  const q = useQuery({
    queryKey: ['replacements'],
    queryFn: () => get<ReplacementRow[]>('/api/replacements'),
  });
  return (
    <>
      <PageTitle
        actions={
          <Button onClick={() => void navigate('/replacements/new')}>Enter a manual invoice</Button>
        }
      >
        Replacement e-invoices
      </PageTitle>
      <p className="mb-3 max-w-3xl text-sm text-slate-600">
        While the system is down, sales are written on BIR-authorized manual invoices. Afterwards,
        enter each one here: it gets an e-invoice that names the manual invoice, to be sent to BIR.
        Check this list against the manual booklet.
      </p>
      <ErrorBox error={q.error} />
      <Card>
        <table className="w-full text-left text-sm">
          <thead className="text-slate-500">
            <tr>
              <th className="py-1">Manual invoice</th>
              <th>Dated</th>
              <th>Branch</th>
              <th>E-invoice</th>
              <th>Entered</th>
              <th className="text-right">Total (₱)</th>
              <th className="pl-4">Status</th>
            </tr>
          </thead>
          <tbody>
            {q.data?.map((r) => (
              <tr key={r.id} className="border-t border-slate-100">
                <td className="py-2 font-mono">{r.manualInvoiceNo}</td>
                <td>{r.manualInvoiceDate}</td>
                <td>{r.branchCode}</td>
                <td className="font-mono">
                  <Link className="text-blue-700 underline" to={`/invoices/${r.id}`}>
                    {r.serialNo}
                  </Link>
                </td>
                <td>{formatDateTime(r.issuedAt)}</td>
                <td className="text-right font-mono">{r.total}</td>
                <td className="pl-4">{r.status === 'issued' ? 'Issued' : 'Cancelled'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {q.data?.length === 0 && (
          <p className="py-2 text-sm text-slate-500">No manual invoices have been entered.</p>
        )}
      </Card>
    </>
  );
}
