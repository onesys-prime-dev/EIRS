/** BIR settings, the transmission list and alerts (system-design §8; api-and-screens §5). */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import {
  get,
  post,
  put,
  type AlertItem,
  type BirEnvironment,
  type BirSettingsInfo,
  type BirStatus,
  type TransmissionItem,
} from '../api';
import {
  Button,
  Card,
  ErrorBox,
  Field,
  formatDateTime,
  Notice,
  PageTitle,
  Select,
  StepUpGate,
  useStepUp,
} from '../components/ui';
import { useCan } from '../session';
import { transmissionLabel } from '../transmission';

const ENV_NAMES: Record<BirEnvironment, string> = {
  fake: 'Practice server (fake BIR, for testing)',
  certification: 'BIR certification (testing with BIR)',
  live: 'Live BIR',
};

const LIGHT = {
  online: { text: 'BIR online', style: 'bg-green-100 text-green-900' },
  degraded: { text: 'BIR degraded', style: 'bg-amber-100 text-amber-900' },
  offline: { text: 'BIR offline', style: 'bg-red-100 text-red-900' },
  not_set_up: { text: 'BIR not set up', style: 'bg-slate-100 text-slate-700' },
} as const;

/** The header light. Polls every 30 seconds; issuing goes on whatever it says. */
export function BirBadge() {
  const q = useQuery({
    queryKey: ['bir-status'],
    queryFn: () => get<BirStatus>('/api/status'),
    refetchInterval: 30_000,
  });
  if (!q.data) return null;
  const l = LIGHT[q.data.status];
  return (
    <Link
      to="/transmissions"
      className={`rounded px-2 py-1 text-xs font-medium ${l.style}`}
      title={`Environment: ${q.data.environment}`}
    >
      {l.text}
      {q.data.waiting > 0 ? ` · ${q.data.waiting} waiting` : ''}
      {q.data.failed > 0
        ? ` · ${q.data.failed} ${q.data.failed === 1 ? 'needs' : 'need'} action`
        : ''}
    </Link>
  );
}

// ───────── settings ─────────

const emptyForm = {
  environment: 'fake' as BirEnvironment,
  applicationId: '',
  userId: '',
  appKey: '',
  password: '',
  signingPrivateKey: '',
  birPublicKey: '',
  eisKeyId: '',
  validFrom: '',
  validTo: '',
};

export function BirSettingsPage() {
  const qc = useQueryClient();
  const info = useQuery({
    queryKey: ['bir-settings'],
    queryFn: () => get<BirSettingsInfo>('/api/bir/credentials'),
  });
  const { withStepUp, stepUpDialog } = useStepUp();
  const [form, setForm] = useState(emptyForm);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const set = (k: keyof typeof emptyForm, v: string) => setForm((f) => ({ ...f, [k]: v }));
  const refresh = () => qc.invalidateQueries({ queryKey: ['bir-settings'] });

  function run(action: () => Promise<void>) {
    setError(null);
    setNotice(null);
    withStepUp(action).catch(setError);
  }

  function save() {
    run(async () => {
      const r = await put<{ pending?: boolean }>('/api/bir/credentials', {
        ...form,
        validFrom: form.validFrom || null,
        validTo: form.validTo || null,
      });
      // The secrets are on the server now; they do not stay in this page.
      setForm((f) => ({ ...emptyForm, environment: f.environment }));
      setNotice(
        r.pending
          ? 'Held. A second administrator has to approve it on the Approvals page before it is saved.'
          : 'Saved. The old credentials for this environment were replaced.',
      );
      await refresh();
    });
  }

  function testConnection(environment: BirEnvironment) {
    run(async () => {
      setTesting(true);
      try {
        const r = await post<{ ok: boolean; message: string }>('/api/bir/test-connection', {
          environment,
        });
        if (r.ok) setNotice(r.message);
        else setError(new Error(r.message));
      } finally {
        setTesting(false);
      }
    });
  }

  function switchTo(environment: BirEnvironment) {
    run(async () => {
      const r = await post<{ pending?: boolean }>('/api/bir/environment', { environment });
      setNotice(
        r.pending
          ? 'Held. A second administrator has to approve the switch on the Approvals page.'
          : `Now using: ${ENV_NAMES[environment]}.`,
      );
      await refresh();
      await qc.invalidateQueries({ queryKey: ['bir-status'] });
    });
  }

  const data = info.data;
  return (
    <>
      <PageTitle>BIR connection</PageTitle>
      <StepUpGate error={info.error} retry={() => info.refetch({ throwOnError: true })} />
      <ErrorBox error={error} />
      {notice && (
        <div className="mb-3">
          <Notice>{notice}</Notice>
        </div>
      )}
      {data && (
        <div className="grid max-w-4xl gap-4">
          <Card className="text-sm">
            <h2 className="mb-2 font-semibold">Where documents go</h2>
            <p className="mb-2">
              Now using: <strong>{ENV_NAMES[data.environment]}</strong>
            </p>
            {!data.eisCertNumber && (
              <p className="mb-2 text-amber-800">
                The EIS certificate number is not entered yet (Company settings). BIR needs it
                before anything can be sent.
              </p>
            )}
            {data.sandbox && (
              <p className="mb-2">This is a test company: it never sends to live BIR.</p>
            )}
            <div className="flex flex-wrap gap-2">
              {data.allowedEnvironments
                .filter((e) => e !== data.environment)
                .map((e) => (
                  <Button key={e} variant="secondary" onClick={() => switchTo(e)}>
                    Use {ENV_NAMES[e]}
                  </Button>
                ))}
            </div>
            <p className="mt-2 text-xs text-slate-500">
              You can switch only when no document is waiting for BIR or needs action.
            </p>
            <p className="mt-3 text-xs text-slate-600">
              {data.callback.enabled ? (
                <>
                  BIR can tell this server when a result is ready. Give BIR this address:{' '}
                  <span className="font-mono">{data.callback.url}</span>. Results are still
                  confirmed with BIR itself, so a missed call only means a short wait.
                </>
              ) : (
                <>
                  This server asks BIR for results every few seconds. Result calls from BIR are
                  switched off.
                </>
              )}
            </p>
          </Card>

          <Card className="text-sm">
            <h2 className="mb-2 font-semibold">Saved credentials</h2>
            {data.credentials.length === 0 ? (
              <p>None yet.</p>
            ) : (
              <table className="w-full text-left">
                <thead className="text-slate-500">
                  <tr>
                    {['Environment', 'Application', 'Key ID', 'Saved', ''].map((h) => (
                      <th key={h} className="px-2 py-1">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.credentials.map((c) => (
                    <tr key={c.environment} className="border-t border-slate-100">
                      <td className="px-2 py-1">{ENV_NAMES[c.environment]}</td>
                      <td className="px-2 py-1">{c.applicationId}</td>
                      <td className="px-2 py-1">{c.eisKeyId}</td>
                      <td className="px-2 py-1">
                        {formatDateTime(c.createdAt)} (version {c.version})
                      </td>
                      <td className="px-2 py-1">
                        <Button
                          variant="secondary"
                          disabled={testing}
                          onClick={() => testConnection(c.environment)}
                        >
                          Test connection
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <p className="mt-2 text-xs text-slate-500">
              Passwords and keys are never shown again after saving.
            </p>
          </Card>

          <Card>
            <h2 className="mb-2 font-semibold">Save credentials</h2>
            <form
              className="grid gap-3 sm:grid-cols-2"
              autoComplete="off"
              onSubmit={(e) => {
                e.preventDefault();
                save();
              }}
            >
              <Select
                label="For"
                value={form.environment}
                onChange={(e) => set('environment', e.target.value)}
              >
                {(['fake', 'certification', 'live'] as const)
                  .filter((e) => data.allowedEnvironments.includes(e))
                  .map((e) => (
                    <option key={e} value={e}>
                      {ENV_NAMES[e]}
                    </option>
                  ))}
              </Select>
              <Field
                label="EIS key ID"
                value={form.eisKeyId}
                onChange={(e) => set('eisKeyId', e.target.value)}
                required
              />
              <Field
                label="Application ID"
                value={form.applicationId}
                onChange={(e) => set('applicationId', e.target.value)}
                required
              />
              <Field
                label="BIR user ID"
                value={form.userId}
                onChange={(e) => set('userId', e.target.value)}
                required
              />
              <Field
                label="Application key"
                type="password"
                autoComplete="off"
                value={form.appKey}
                onChange={(e) => set('appKey', e.target.value)}
                required
              />
              <Field
                label="BIR password"
                type="password"
                autoComplete="off"
                value={form.password}
                onChange={(e) => set('password', e.target.value)}
                required
              />
              <Field
                label="Valid from"
                type="date"
                value={form.validFrom}
                onChange={(e) => set('validFrom', e.target.value)}
              />
              <Field
                label="Valid until"
                type="date"
                value={form.validTo}
                onChange={(e) => set('validTo', e.target.value)}
              />
              <label className="flex flex-col gap-1 text-sm font-medium sm:col-span-2">
                Signing private key (PEM)
                <textarea
                  className="h-28 rounded border border-slate-300 px-3 py-2 font-mono text-xs"
                  autoComplete="off"
                  spellCheck={false}
                  value={form.signingPrivateKey}
                  onChange={(e) => set('signingPrivateKey', e.target.value)}
                  required
                />
              </label>
              <label className="flex flex-col gap-1 text-sm font-medium sm:col-span-2">
                BIR public key (PEM)
                <textarea
                  className="h-24 rounded border border-slate-300 px-3 py-2 font-mono text-xs"
                  spellCheck={false}
                  value={form.birPublicKey}
                  onChange={(e) => set('birPublicKey', e.target.value)}
                  required
                />
              </label>
              <div className="sm:col-span-2">
                <Button type="submit">Save credentials</Button>
              </div>
            </form>
          </Card>
        </div>
      )}
      {stepUpDialog}
    </>
  );
}

// ───────── transmissions and alerts ─────────

const FILTERS = [
  ['', 'Not yet registered'],
  ['failed_needs_action', 'Needs action'],
  ['retrying', 'Retrying'],
  ['pending', 'Waiting'],
  ['received', 'Sent, awaiting registration'],
  ['registered', 'Registered'],
  ['cancelled', 'Cancelled'],
] as const;

export function TransmissionsPage() {
  const qc = useQueryClient();
  const can = useCan();
  const [status, setStatus] = useState('');
  const [error, setError] = useState<unknown>(null);
  const list = useQuery({
    queryKey: ['transmissions', status],
    queryFn: () =>
      get<{ items: TransmissionItem[] }>(`/api/transmissions${status ? `?status=${status}` : ''}`),
    refetchInterval: 30_000,
  });
  const alerts = useQuery({
    queryKey: ['alerts'],
    queryFn: () => get<AlertItem[]>('/api/alerts'),
    refetchInterval: 60_000,
  });

  async function act(path: string, keys: string[]) {
    setError(null);
    try {
      await post(path);
      await Promise.all(keys.map((k) => qc.invalidateQueries({ queryKey: [k] })));
    } catch (e) {
      setError(e);
    }
  }

  return (
    <>
      <PageTitle>BIR transmissions</PageTitle>
      <ErrorBox error={error} />
      {alerts.data && alerts.data.length > 0 && (
        <Card className="mb-4 text-sm">
          <h2 className="mb-2 font-semibold">Alerts</h2>
          <ul className="grid gap-2">
            {alerts.data.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-2">
                <span className="rounded bg-slate-100 px-1.5 py-0.5 text-xs font-medium">
                  {a.severity}
                </span>
                <span>{a.message}</span>
                <span className="text-xs text-slate-500">{formatDateTime(a.createdAt)}</span>
                {a.acknowledgedAt ? (
                  <span className="text-xs text-slate-500">Seen</span>
                ) : (
                  can('alert.acknowledge') && (
                    <Button
                      variant="secondary"
                      onClick={() =>
                        void act(`/api/alerts/${a.id}/acknowledge`, ['alerts', 'bir-status'])
                      }
                    >
                      Mark as seen
                    </Button>
                  )
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
      <div className="mb-3 max-w-xs">
        <Select label="Show" value={status} onChange={(e) => setStatus(e.target.value)}>
          {FILTERS.map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </Select>
      </div>
      <ErrorBox error={list.error} />
      {list.data && (
        <Card className="overflow-x-auto">
          {list.data.items.length === 0 ? (
            <p className="text-sm">Nothing here.</p>
          ) : (
            <table className="w-full text-left text-sm">
              <thead className="text-slate-500">
                <tr>
                  {['Document', 'Class', 'Status', 'Tries', 'Next try', 'BIR answer', ''].map(
                    (h) => (
                      <th key={h} className="px-2 py-1">
                        {h}
                      </th>
                    ),
                  )}
                </tr>
              </thead>
              <tbody>
                {list.data.items.map((t) => (
                  <tr key={t.id} className="border-t border-slate-100 align-top">
                    <td className="px-2 py-1">
                      <Link
                        className="text-blue-700 underline"
                        to={`/${t.documentType === 'invoice' ? 'invoices' : 'memos'}/${t.documentId}`}
                      >
                        {t.serialNo ?? t.documentId.slice(0, 8)}
                      </Link>
                    </td>
                    <td className="px-2 py-1">{t.transClass}</td>
                    <td className="px-2 py-1">{transmissionLabel(t.status)}</td>
                    <td className="px-2 py-1">{t.attempts}</td>
                    <td className="px-2 py-1">{formatDateTime(t.nextAttemptAt)}</td>
                    <td className="px-2 py-1">
                      {t.lastResultCode ? `${t.lastResultCode}: ${t.lastResultMessage ?? ''}` : '—'}
                    </td>
                    <td className="px-2 py-1">
                      {(t.status === 'failed_needs_action' ||
                        (t.status === 'received' &&
                          t.receivedAt !== null &&
                          Date.now() - new Date(t.receivedAt).getTime() > 72 * 3600_000)) &&
                        can('transmission.retry') && (
                          <Button
                            variant="secondary"
                            onClick={() =>
                              void act(`/api/transmissions/${t.id}/retry`, [
                                'transmissions',
                                'bir-status',
                              ])
                            }
                          >
                            Send again
                          </Button>
                        )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      )}
    </>
  );
}
