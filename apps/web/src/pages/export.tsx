import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { get, post } from '../api';
import {
  Button,
  Card,
  ConfirmDialog,
  ErrorBox,
  PageTitle,
  StepUpGate,
  formatDateTime,
  useStepUp,
} from '../components/ui';

interface ExportRow {
  id: string;
  status: 'queued' | 'building' | 'ready' | 'failed' | 'expired';
  createdAt: string;
  expiresAt: string | null;
  downloadedAt: string | null;
  size: string | null;
  sha256: string | null;
  note: string | null;
}

const STATUS = {
  queued: 'Waiting',
  building: 'Being made',
  ready: 'Ready',
  failed: 'Failed',
  expired: 'Deleted after 7 days',
};

const fileSize = (bytes: string) =>
  Number(bytes) < 1_048_576
    ? `${Math.ceil(Number(bytes) / 1024)} KB`
    : `${(Number(bytes) / 1_048_576).toFixed(1)} MB`;

export function ExportPage() {
  const qc = useQueryClient();
  const list = useQuery({
    queryKey: ['exports'],
    queryFn: () => get<ExportRow[]>('/api/exports'),
    refetchInterval: (q) =>
      q.state.data?.some((j) => j.status === 'queued' || j.status === 'building') ? 2000 : false,
  });
  const { withStepUp, stepUpDialog } = useStepUp();
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['exports'] });

  return (
    <>
      <PageTitle actions={list.data && <Button onClick={() => setAsking(true)}>New export</Button>}>
        Data export
      </PageTitle>
      {list.error ? <StepUpGate error={list.error} retry={refresh} /> : null}
      <ErrorBox error={error} />
      {list.data && (
        <Card>
          <p className="mb-3 text-sm text-slate-600">
            A ZIP with all your company’s data: tables as CSV and JSON, a copy of every invoice and
            credit memo, reports and the audit trail. It works without EIRS. It is kept for 7 days.
          </p>
          <table className="w-full text-left text-sm">
            <thead className="text-slate-500">
              <tr>
                <th className="py-1">Asked</th>
                <th>Status</th>
                <th>Size</th>
                <th>Kept until</th>
                <th>Last downloaded</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.data.map((j) => (
                <tr key={j.id} className="border-t border-slate-100 align-top">
                  <td className="py-2">{formatDateTime(j.createdAt)}</td>
                  <td>
                    {STATUS[j.status]}
                    {j.note && <div className="text-amber-700">{j.note}</div>}
                    {j.sha256 && (
                      <div className="max-w-56 truncate text-xs text-slate-500" title={j.sha256}>
                        SHA-256 {j.sha256}
                      </div>
                    )}
                  </td>
                  <td>{j.size ? fileSize(j.size) : '—'}</td>
                  <td>{formatDateTime(j.expiresAt)}</td>
                  <td>{formatDateTime(j.downloadedAt)}</td>
                  <td className="text-right">
                    {j.status === 'ready' && (
                      <Button
                        variant="secondary"
                        onClick={() => {
                          setError(null);
                          // Confirms first if needed, then lets the browser save it straight to disk.
                          withStepUp(async () => {
                            await get('/api/exports');
                            window.location.assign(`/api/exports/${j.id}/file`);
                          }).catch(setError);
                        }}
                      >
                        Download
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
              {list.data.length === 0 && (
                <tr>
                  <td colSpan={6} className="py-2 text-slate-500">
                    No exports yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </Card>
      )}
      <ConfirmDialog
        open={asking}
        title="Make a full export?"
        message="The file will hold personal data, including discount ID numbers, in readable form. Your administrators are told that an export was asked for."
        confirmLabel="Make the export"
        onClose={() => setAsking(false)}
        onConfirm={async () => {
          await withStepUp(async () => {
            await post('/api/exports');
          });
          await refresh();
        }}
      />
      {stepUpDialog}
    </>
  );
}
