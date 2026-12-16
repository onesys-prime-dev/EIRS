/** API keys and webhooks for a client's POS or accounting system, and the test company. */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { API_ACTIONS, WEBHOOK_EVENTS, type ApiAction, type WebhookEvent } from '@eirs/shared';
import {
  get,
  patch,
  post,
  type ApiKeyRow,
  type DeliveryRow,
  type SandboxInfo,
  type WebhookRow,
} from '../api';
import {
  Button,
  Card,
  ConfirmDialog,
  Dialog,
  ErrorBox,
  Field,
  formatDateTime,
  Notice,
  PageTitle,
  Select,
  ShownOnce,
  StepUpGate,
  useStepUp,
} from '../components/ui';
import { useVersion } from '../session';
import { useBranches } from './company';

const ACTION_LABELS: Record<ApiAction, string> = {
  'invoice.issue': 'Issue invoices',
  'invoice.read': 'Look up invoices',
  'invoice.pdf': 'Download invoice PDFs',
  'invoice.cancel': 'Cancel invoices',
  'memo.issue': 'Issue credit memos',
  'product.read': 'Look up products',
};

const EVENT_LABELS: Record<WebhookEvent, string> = {
  'invoice.cancelled': 'Invoice cancelled',
  'invoice.transmitted': 'Invoice received by BIR (from Step 6)',
  'invoice.transmission_failed': 'Invoice not accepted by BIR (from Step 6)',
  'memo.transmitted': 'Credit memo received by BIR (from Step 6)',
  'memo.transmission_failed': 'Credit memo not accepted by BIR (from Step 6)',
};

function toggle<T>(list: readonly T[], value: T): T[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

function Check({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: () => void;
}) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <input type="checkbox" checked={checked} onChange={onChange} />
      {label}
    </label>
  );
}

// ───────── API keys ─────────

function TestCompanyCard({ info }: { info: SandboxInfo }) {
  const qc = useQueryClient();
  const { withStepUp, stepUpDialog } = useStepUp();
  const [asking, setAsking] = useState(false);
  return (
    <Card className="mb-4 text-sm">
      <h2 className="mb-1 font-semibold">Test company</h2>
      {info.isSandbox ? (
        <p>
          This is the test company. Keys made here are test keys, and nothing here is a real
          document.
        </p>
      ) : info.sandbox ? (
        <p>
          Test keys are made in <strong>{info.sandbox.name}</strong>. Choose it from the company
          list at the top.
        </p>
      ) : (
        <>
          <p className="mb-2">
            Try a POS out without making real invoices. The test company is a copy of your branches,
            products and tax settings, with its own numbers.
          </p>
          <Button variant="secondary" onClick={() => setAsking(true)}>
            Create the test company
          </Button>
        </>
      )}
      <ConfirmDialog
        open={asking}
        title="Create the test company?"
        message="It is added to the company list of every client administrator. It can be made once."
        confirmLabel="Create"
        onClose={() => setAsking(false)}
        onConfirm={async () => {
          await withStepUp(async () => {
            await post('/api/sandbox');
          });
          await qc.invalidateQueries();
        }}
      />
      {stepUpDialog}
    </Card>
  );
}

function NewKeyDialog({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (key: string) => void;
}) {
  const branches = useBranches();
  const { withStepUp, stepUpDialog } = useStepUp();
  const [name, setName] = useState('');
  const [branchId, setBranchId] = useState('');
  const [actions, setActions] = useState<ApiAction[]>(['invoice.issue', 'invoice.read']);
  const [addresses, setAddresses] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const active = branches.data?.filter((b) => b.status === 'active') ?? [];
  return (
    <Dialog open={open} title="New API key" onClose={onClose}>
      <form
        className="grid gap-3"
        onSubmit={(ev) => {
          ev.preventDefault();
          setBusy(true);
          setError(null);
          withStepUp(async () => {
            const made = await post<{ key: string }>('/api/api-clients', {
              name,
              branchId: branchId || active[0]?.id,
              actions,
              ipAllowlist: addresses.split(/[\s,]+/).filter(Boolean),
            });
            setName('');
            onCreated(made.key);
          })
            .catch(setError)
            .finally(() => setBusy(false));
        }}
      >
        <Field
          label="Name"
          hint="Which system uses it, such as “Front counter POS”"
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          maxLength={100}
        />
        <Select label="Branch" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
          {active.map((b) => (
            <option key={b.id} value={b.id}>
              {b.branchCode} {b.name}
            </option>
          ))}
        </Select>
        <fieldset className="grid gap-1">
          <legend className="text-sm font-medium">The key may</legend>
          {API_ACTIONS.map((a) => (
            <Check
              key={a}
              label={ACTION_LABELS[a]}
              checked={actions.includes(a)}
              onChange={() => setActions((list) => toggle(list, a))}
            />
          ))}
        </fieldset>
        <Field
          label="Allowed addresses (optional)"
          hint="IP addresses or ranges such as 203.0.113.0/24. Empty means any address."
          value={addresses}
          onChange={(e) => setAddresses(e.target.value)}
        />
        <ErrorBox error={error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy || actions.length === 0}>
            Create key
          </Button>
        </div>
      </form>
      {stepUpDialog}
    </Dialog>
  );
}

function keyState(k: ApiKeyRow): string {
  if (k.revokedAt) return 'Revoked';
  return new Date(k.expiresAt).getTime() <= Date.now() ? 'Expired' : 'Active';
}

export function ApiKeysPage() {
  const qc = useQueryClient();
  const branches = useBranches();
  const keys = useQuery({
    queryKey: ['api-clients'],
    queryFn: () => get<ApiKeyRow[]>('/api/api-clients'),
  });
  const sandbox = useQuery({
    queryKey: ['sandbox'],
    queryFn: () => get<SandboxInfo>('/api/sandbox'),
    enabled: keys.isSuccess,
  });
  const { withStepUp, stepUpDialog } = useStepUp();
  const [adding, setAdding] = useState(false);
  const [shown, setShown] = useState<string | null>(null);
  const [act, setAct] = useState<{ key: ApiKeyRow; what: 'rotate' | 'revoke' } | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['api-clients'] });
  const branch = (id: string) => branches.data?.find((b) => b.id === id)?.name ?? '—';

  return (
    <>
      <PageTitle
        actions={keys.isSuccess && <Button onClick={() => setAdding(true)}>New API key</Button>}
      >
        API keys
      </PageTitle>
      <StepUpGate error={keys.error} retry={() => keys.refetch({ throwOnError: true })} />
      {sandbox.data && <TestCompanyCard info={sandbox.data} />}
      {keys.data && (
        <Card className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-slate-500">
              <tr>
                {['Name', 'Branch', 'Key', 'May', 'Expires', 'Last used', 'State', ''].map((h) => (
                  <th key={h} className="px-2 py-1">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {keys.data.map((k) => (
                <tr key={k.id} className="border-t border-slate-100 align-top">
                  <td className="px-2 py-1">{k.name}</td>
                  <td className="px-2 py-1">{branch(k.branchId)}</td>
                  <td className="px-2 py-1 font-mono text-xs whitespace-nowrap">
                    eirs_{k.environment}_{k.keyId}_…{k.secretLast4}
                  </td>
                  <td className="px-2 py-1">
                    {k.actions.map((a) => ACTION_LABELS[a as ApiAction]).join(', ')}
                    {k.ipAllowlist.length > 0 && (
                      <div className="text-xs text-slate-500">From {k.ipAllowlist.join(', ')}</div>
                    )}
                  </td>
                  <td className="px-2 py-1">{formatDateTime(k.expiresAt)}</td>
                  <td className="px-2 py-1">{formatDateTime(k.lastUsedAt)}</td>
                  <td className="px-2 py-1">{keyState(k)}</td>
                  <td className="px-2 py-1">
                    {keyState(k) === 'Active' && (
                      <div className="flex gap-2">
                        <Button
                          variant="secondary"
                          onClick={() => setAct({ key: k, what: 'rotate' })}
                        >
                          Rotate
                        </Button>
                        <Button variant="danger" onClick={() => setAct({ key: k, what: 'revoke' })}>
                          Revoke
                        </Button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {keys.data.length === 0 && <p className="py-2 text-sm text-slate-500">No keys yet.</p>}
        </Card>
      )}
      <p className="mt-3 text-sm">
        For the POS developer:{' '}
        <a className="text-blue-700 underline" href="/v1/openapi.json">
          API description (OpenAPI)
        </a>
      </p>

      <NewKeyDialog
        open={adding}
        onClose={() => setAdding(false)}
        onCreated={(key) => {
          setAdding(false);
          setShown(key);
          void refresh();
        }}
      />
      <ConfirmDialog
        open={act !== null}
        title={act?.what === 'rotate' ? 'Rotate this key?' : 'Revoke this key?'}
        message={
          act?.what === 'rotate'
            ? `A new key is made for “${act.key.name}”. The old one keeps working for 14 days.`
            : `“${act?.key.name ?? ''}” stops working at once. This cannot be undone.`
        }
        confirmLabel={act?.what === 'rotate' ? 'Rotate' : 'Revoke'}
        danger={act?.what === 'revoke'}
        onClose={() => setAct(null)}
        onConfirm={async () => {
          const { key, what } = act!;
          await withStepUp(async () => {
            const made = await post<{ key: string } | undefined>(
              `/api/api-clients/${key.id}/${what}`,
            );
            if (made?.key) setShown(made.key);
          });
          await refresh();
        }}
      />
      <ShownOnce value={shown} onClose={() => setShown(null)} />
      {stepUpDialog}
    </>
  );
}

// ───────── webhooks ─────────

function NewWebhookDialog({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (secret: string) => void;
}) {
  const version = useVersion();
  const { withStepUp, stepUpDialog } = useStepUp();
  const [url, setUrl] = useState('');
  const [events, setEvents] = useState<WebhookEvent[]>(['invoice.cancelled']);
  const [allowPrivateNetwork, setPrivate] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} title="New webhook" onClose={onClose}>
      <form
        className="grid gap-3"
        onSubmit={(ev) => {
          ev.preventDefault();
          setBusy(true);
          setError(null);
          withStepUp(async () => {
            const made = await post<{ secret: string }>('/api/webhooks', {
              url,
              events,
              allowPrivateNetwork,
            });
            setUrl('');
            onCreated(made.secret);
          })
            .catch(setError)
            .finally(() => setBusy(false));
        }}
      >
        <Field
          label="Address"
          type="url"
          hint="Where messages are sent, such as https://pos.example.ph/eirs"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          required
          maxLength={500}
        />
        <fieldset className="grid gap-1">
          <legend className="text-sm font-medium">Send a message for</legend>
          {WEBHOOK_EVENTS.map((e) => (
            <Check
              key={e}
              label={EVENT_LABELS[e]}
              checked={events.includes(e)}
              onChange={() => setEvents((list) => toggle(list, e))}
            />
          ))}
        </fieldset>
        {version.data?.mode === 'A' && (
          <Check
            label="The address is on our own network"
            checked={allowPrivateNetwork}
            onChange={() => setPrivate((v) => !v)}
          />
        )}
        <ErrorBox error={error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy || events.length === 0}>
            Add webhook
          </Button>
        </div>
      </form>
      {stepUpDialog}
    </Dialog>
  );
}

function Deliveries({ webhook }: { webhook: WebhookRow }) {
  const q = useQuery({
    queryKey: ['deliveries', webhook.id],
    queryFn: () => get<DeliveryRow[]>(`/api/webhooks/${webhook.id}/deliveries`),
    refetchInterval: 5000,
  });
  return (
    <Card className="mt-4 overflow-x-auto">
      <h2 className="mb-2 font-semibold break-all">Messages to {webhook.url}</h2>
      <StepUpGate error={q.error} retry={() => q.refetch({ throwOnError: true })} />
      <table className="w-full text-left text-sm">
        <thead className="text-slate-500">
          <tr>
            {['Made', 'Event', 'State', 'Tries', 'Answer', 'Delivered'].map((h) => (
              <th key={h} className="px-2 py-1">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {q.data?.map((d) => (
            <tr key={d.id} className="border-t border-slate-100">
              <td className="px-2 py-1">{formatDateTime(d.createdAt)}</td>
              <td className="px-2 py-1">{d.eventType}</td>
              <td className="px-2 py-1">{d.status}</td>
              <td className="px-2 py-1">{d.attempts}</td>
              <td className="px-2 py-1">{d.responseStatus ?? '—'}</td>
              <td className="px-2 py-1">{formatDateTime(d.deliveredAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {q.data?.length === 0 && <p className="py-2 text-sm text-slate-500">Nothing sent yet.</p>}
    </Card>
  );
}

export function WebhooksPage() {
  const qc = useQueryClient();
  const hooks = useQuery({
    queryKey: ['webhooks'],
    queryFn: () => get<WebhookRow[]>('/api/webhooks'),
  });
  const { withStepUp, stepUpDialog } = useStepUp();
  const [adding, setAdding] = useState(false);
  const [shown, setShown] = useState<string | null>(null);
  const [selected, setSelected] = useState<WebhookRow | null>(null);
  const [newSecretFor, setNewSecretFor] = useState<WebhookRow | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['webhooks'] });

  function run(action: () => Promise<void>) {
    setError(null);
    setNotice(null);
    withStepUp(action).catch(setError);
  }

  return (
    <>
      <PageTitle
        actions={hooks.isSuccess && <Button onClick={() => setAdding(true)}>New webhook</Button>}
      >
        Webhooks
      </PageTitle>
      <StepUpGate error={hooks.error} retry={() => hooks.refetch({ throwOnError: true })} />
      <ErrorBox error={error} />
      {notice && (
        <div className="mb-3">
          <Notice>{notice}</Notice>
        </div>
      )}
      {hooks.data && (
        <Card className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-slate-500">
              <tr>
                {['Address', 'Events', 'State', ''].map((h) => (
                  <th key={h} className="px-2 py-1">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {hooks.data.map((w) => (
                <tr key={w.id} className="border-t border-slate-100 align-top">
                  <td className="px-2 py-1 break-all">{w.url}</td>
                  <td className="px-2 py-1">
                    {w.events.map((e) => (
                      <div key={e}>{e}</div>
                    ))}
                  </td>
                  <td className="px-2 py-1">{w.status === 'active' ? 'On' : 'Off'}</td>
                  <td className="px-2 py-1">
                    <div className="flex flex-wrap gap-2">
                      <Button variant="secondary" onClick={() => setSelected(w)}>
                        Messages
                      </Button>
                      <Button
                        variant="secondary"
                        disabled={w.status !== 'active'}
                        onClick={() =>
                          run(async () => {
                            await post(`/api/webhooks/${w.id}/test`);
                            setSelected(w);
                            setNotice('A test message is on its way.');
                            await qc.invalidateQueries({ queryKey: ['deliveries', w.id] });
                          })
                        }
                      >
                        Test
                      </Button>
                      <Button
                        variant="secondary"
                        onClick={() =>
                          run(async () => {
                            await patch(`/api/webhooks/${w.id}`, {
                              status: w.status === 'active' ? 'disabled' : 'active',
                            });
                            await refresh();
                          })
                        }
                      >
                        {w.status === 'active' ? 'Turn off' : 'Turn on'}
                      </Button>
                      <Button variant="secondary" onClick={() => setNewSecretFor(w)}>
                        New secret
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {hooks.data.length === 0 && (
            <p className="py-2 text-sm text-slate-500">No webhooks yet.</p>
          )}
        </Card>
      )}
      {selected && <Deliveries webhook={selected} />}

      <NewWebhookDialog
        open={adding}
        onClose={() => setAdding(false)}
        onCreated={(secret) => {
          setAdding(false);
          setShown(secret);
          void refresh();
        }}
      />
      <ConfirmDialog
        open={newSecretFor !== null}
        title="Make a new secret?"
        message="The old secret stops at once. Messages fail their check until the receiver has the new one."
        confirmLabel="Make new secret"
        onClose={() => setNewSecretFor(null)}
        onConfirm={async () => {
          const id = newSecretFor!.id;
          await withStepUp(async () => {
            const made = await post<{ secret: string }>(`/api/webhooks/${id}/secret`);
            setShown(made.secret);
          });
        }}
      />
      <ShownOnce value={shown} onClose={() => setShown(null)} />
      {stepUpDialog}
    </>
  );
}
