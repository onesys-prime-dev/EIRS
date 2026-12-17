import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { get, post } from '../api';
import {
  Button,
  Card,
  ErrorBox,
  Notice,
  PageTitle,
  formatDateTime,
  useStepUp,
} from '../components/ui';
import { useMe } from '../session';

interface Item {
  id: string;
  kind: 'bir_credentials' | 'bir_environment' | 'credit_memo' | 'approval_off';
  summary: string;
  status: 'pending' | 'approved' | 'rejected' | 'failed' | 'expired';
  requestedBy: string;
  requestedAt: string;
  expiresAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  note: string | null;
  mine: boolean;
  canApprove: boolean;
}

const STATUS: Record<Item['status'], string> = {
  pending: 'Waiting',
  approved: 'Approved',
  rejected: 'Rejected',
  failed: 'Approved, but it failed',
  expired: 'Ran out of time',
};

/** Changes held for a second person (BIR keys, BIR environment, credit memos). */
export function ApprovalsPage() {
  const qc = useQueryClient();
  const me = useMe();
  const canManage = me.data?.permissions.includes('bir.manage') ?? false;
  const q = useQuery({
    queryKey: ['approvals'],
    queryFn: () => get<{ required: boolean; items: Item[] }>('/api/approvals'),
  });
  const { withStepUp, stepUpDialog } = useStepUp();
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['approvals'] });

  const act = useMutation({
    mutationFn: async (fn: () => Promise<void>) => {
      setError(null);
      setNotice(null);
      await fn();
      await refresh();
    },
    onError: setError,
  });

  const approve = (id: string) =>
    act.mutate(() =>
      withStepUp(async () => {
        await post(`/api/approvals/${id}/approve`);
        setNotice('Approved and done.');
        await qc.invalidateQueries({ queryKey: ['bir-settings'] });
      }),
    );
  const reject = (id: string) =>
    act.mutate(async () => {
      await post(`/api/approvals/${id}/reject`, {});
      setNotice('Done. It will not go ahead.');
    });
  const setting = (required: boolean) =>
    act.mutate(() =>
      withStepUp(async () => {
        const r = await post<{ pending?: boolean }>('/api/approvals/setting', { required });
        setNotice(
          r.pending
            ? 'Turning it off now waits for a second person to approve.'
            : 'Second approval is on.',
        );
      }),
    );

  const items = q.data?.items ?? [];
  return (
    <>
      <PageTitle>Approvals</PageTitle>
      <ErrorBox error={q.error ?? error} />
      {notice && (
        <div className="mb-3">
          <Notice>{notice}</Notice>
        </div>
      )}
      <div className="grid max-w-4xl gap-4">
        <Card>
          <h2 className="mb-2 font-semibold">Second approval</h2>
          <p className="mb-3 text-sm text-slate-600">
            When on, saving BIR keys, switching the BIR environment and issuing a credit memo wait
            until a second person approves. The person who asked cannot approve their own request.
          </p>
          <p className="mb-3 text-sm">
            Now: <strong>{q.data?.required ? 'On' : 'Off'}</strong>
          </p>
          {canManage && (
            <Button
              variant="secondary"
              disabled={act.isPending}
              onClick={() => setting(!q.data?.required)}
            >
              {q.data?.required ? 'Ask to turn off' : 'Turn on'}
            </Button>
          )}
        </Card>

        <Card>
          <h2 className="mb-3 font-semibold">Requests</h2>
          {items.length === 0 ? (
            <p className="text-sm text-slate-500">Nothing is waiting.</p>
          ) : (
            <table className="w-full text-left text-sm">
              <thead className="text-slate-500">
                <tr>
                  <th className="py-1">What</th>
                  <th>Asked by</th>
                  <th>When</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {items.map((i) => (
                  <tr key={i.id} className="border-t border-slate-100 align-top">
                    <td className="py-2">{i.summary}</td>
                    <td>{i.mine ? 'You' : i.requestedBy}</td>
                    <td>{formatDateTime(i.requestedAt)}</td>
                    <td>
                      {STATUS[i.status]}
                      {i.decidedBy && (
                        <span className="block text-xs text-slate-500">by {i.decidedBy}</span>
                      )}
                      {i.note && <span className="block text-xs text-slate-500">{i.note}</span>}
                    </td>
                    <td className="space-x-2 text-right whitespace-nowrap">
                      {i.canApprove && (
                        <Button disabled={act.isPending} onClick={() => approve(i.id)}>
                          Approve
                        </Button>
                      )}
                      {i.status === 'pending' && (i.canApprove || i.mine) && (
                        <Button
                          variant="secondary"
                          disabled={act.isPending}
                          onClick={() => reject(i.id)}
                        >
                          {i.mine ? 'Withdraw' : 'Reject'}
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </div>
      {stepUpDialog}
    </>
  );
}
