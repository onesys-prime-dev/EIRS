/** The platform console for our own staff (Mode B): companies, status, backups, support access, release. */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Navigate, NavLink, Outlet, useNavigate } from 'react-router';
import { get, post } from '../api';
import {
  Button,
  Card,
  ConfirmDialog,
  Dialog,
  ErrorBox,
  Field,
  Notice,
  PageTitle,
  Select,
  formatDateTime,
  useStepUp,
} from '../components/ui';
import { useMe, useResetCache, useSwitchContext } from '../session';

const ROLE_NAMES: Record<string, string> = {
  esp_admin: 'Platform admin',
  esp_support: 'Support',
};

/** The screens, in the order staff meet them, each with the permission that opens it. */
const SCREENS = [
  { to: '/platform/companies', label: 'Companies', permission: 'platform.companies' },
  { to: '/platform/status', label: 'System status', permission: 'platform.status' },
  {
    to: '/platform/support',
    label: 'Support access',
    permission: 'platform.support_grant.request',
  },
  { to: '/platform/backups', label: 'Backups', permission: 'platform.backups' },
  { to: '/platform/release', label: 'Release', permission: 'platform.version' },
] as const;

export function PlatformLayout() {
  const me = useMe();
  const navigate = useNavigate();
  const reset = useResetCache();
  const platform = me.data?.platform;
  const allowed = SCREENS.filter((s) => platform?.permissions.includes(s.permission));

  async function logout() {
    try {
      await post('/api/auth/logout');
    } finally {
      reset();
      void navigate('/login');
    }
  }

  return (
    <div className="flex min-h-screen flex-col">
      <header className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-slate-200 bg-white px-5 py-3">
        <span className="rounded bg-slate-900 px-2 py-1 text-sm font-bold text-white">
          EIRS Platform
        </span>
        <nav aria-label="Platform" className="flex flex-wrap gap-1">
          {allowed.map((s) => (
            <NavLink
              key={s.to}
              to={s.to}
              className={({ isActive }) =>
                `rounded px-3 py-1.5 text-sm ${
                  isActive
                    ? 'bg-blue-50 font-medium text-blue-800'
                    : 'text-slate-700 hover:bg-slate-100'
                }`
              }
            >
              {s.label}
            </NavLink>
          ))}
        </nav>
        <span className="ml-auto text-sm text-slate-600">
          {me.data?.user.name} · {ROLE_NAMES[platform?.role ?? ''] ?? platform?.role}
        </span>
        <NavLink to="/me" className="text-sm text-blue-700 underline">
          My profile
        </NavLink>
        <button
          type="button"
          className="text-sm text-blue-700 underline"
          onClick={() => void logout()}
        >
          Sign out
        </button>
      </header>
      <main className="mx-auto w-full max-w-6xl flex-1 p-4">
        <Outlet />
      </main>
    </div>
  );
}

/** The first screen this person may open. */
export function PlatformHome() {
  const me = useMe();
  const first = SCREENS.find((s) => me.data?.platform?.permissions.includes(s.permission));
  return first ? (
    <Navigate to={first.to} replace />
  ) : (
    <p className="text-sm">Your role has no platform screens.</p>
  );
}

const th = 'px-2 py-1 font-medium';
const td = 'px-2 py-1 align-top';

function Head({ cols }: { cols: string[] }) {
  return (
    <thead className="text-slate-500">
      <tr>
        {cols.map((h, i) => (
          <th key={`${h}${i}`} className={th}>
            {h}
          </th>
        ))}
      </tr>
    </thead>
  );
}

// ───────────────────────────── companies ─────────────────────────────

interface CompanyRow {
  id: string;
  name: string;
  registeredName: string;
  tin: string;
  branchCode: string;
  accessMode: 'active' | 'read_only' | 'closed';
  birEnvironment: string;
  eisCertified: boolean;
  users: number;
  openAlerts: number;
  createdAt: string;
}

const ACCESS = {
  active: 'Active',
  read_only: 'Read-only',
  closed: 'Closed',
};

const ACCESS_EFFECT = {
  active: 'The company can issue and change records again.',
  read_only: 'The company can still view and export, but cannot make or change any record.',
  closed: 'The company can only view and export. Use this when the client has left.',
};

const emptyCompany = {
  tin: '',
  registeredName: '',
  tradeName: '',
  rdoCode: '',
  addressLine: '',
  barangay: '',
  city: '',
  province: '',
  zip: '',
  vatRegistered: true,
  adminEmail: '',
  adminName: '',
};

export function CompaniesPage() {
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const list = useQuery({
    queryKey: ['platform-companies', q],
    queryFn: () =>
      get<{ items: CompanyRow[]; total: number }>(
        `/api/platform/companies${q ? `?q=${encodeURIComponent(q)}` : ''}`,
      ),
  });
  const [adding, setAdding] = useState(false);
  const [changing, setChanging] = useState<CompanyRow | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['platform-companies'] });

  return (
    <>
      <PageTitle
        actions={
          <Button
            onClick={() => {
              setNotice(null);
              setAdding(true);
            }}
          >
            Set up a company
          </Button>
        }
      >
        Companies
      </PageTitle>
      {notice && <Notice>{notice}</Notice>}
      <form
        className="my-3 flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setQ(search.trim());
        }}
      >
        <Field
          label="Search by name or TIN"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <Button type="submit">Search</Button>
      </form>
      <ErrorBox error={list.error} />
      {list.data && (
        <Card className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <Head
              cols={[
                'Company',
                'TIN',
                'Access',
                'BIR',
                'EIS certificate',
                'Users',
                'Open alerts',
                '',
              ]}
            />
            <tbody>
              {list.data.items.map((c) => (
                <tr key={c.id} className="border-t border-slate-100">
                  <td className={td}>{c.name}</td>
                  <td className={`${td} whitespace-nowrap`}>
                    {c.tin}-{c.branchCode}
                  </td>
                  <td className={td}>{ACCESS[c.accessMode]}</td>
                  <td className={td}>{c.birEnvironment}</td>
                  <td className={td}>{c.eisCertified ? 'Set' : 'Not yet'}</td>
                  <td className={td}>{c.users}</td>
                  <td className={td}>{c.openAlerts}</td>
                  <td className={td}>
                    <Button variant="secondary" onClick={() => setChanging(c)}>
                      Change access
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {list.data.items.length === 0 && (
            <p className="py-2 text-sm text-slate-500">No company matches.</p>
          )}
          {list.data.total > list.data.items.length && (
            <p className="mt-2 text-sm text-slate-500">
              {list.data.items.length} of {list.data.total} are shown. Search to narrow it.
            </p>
          )}
        </Card>
      )}
      {adding && (
        <AddCompany
          onClose={() => setAdding(false)}
          onDone={(invited) => {
            setAdding(false);
            setNotice(
              invited
                ? 'Company set up. The administrator was sent an invitation by email.'
                : 'Company set up. The administrator already had an account and was told by email.',
            );
            void refresh();
          }}
        />
      )}
      {changing && (
        <ChangeAccess
          company={changing}
          onClose={() => setChanging(null)}
          onDone={() => {
            setChanging(null);
            void refresh();
          }}
        />
      )}
    </>
  );
}

function AddCompany({
  onClose,
  onDone,
}: {
  onClose: () => void;
  onDone: (adminInvited: boolean) => void;
}) {
  const [f, setF] = useState(emptyCompany);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const { withStepUp, stepUpDialog } = useStepUp();
  const text = (key: keyof typeof emptyCompany, label: string, more: { hint?: string } = {}) => (
    <Field
      label={label}
      value={String(f[key])}
      onChange={(e) => setF({ ...f, [key]: e.target.value })}
      {...more}
    />
  );

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      let invited = true;
      await withStepUp(async () => {
        const r = await post<{ adminInvited: boolean }>('/api/platform/companies', {
          ...f,
          tradeName: f.tradeName || undefined,
          barangay: f.barangay || undefined,
        });
        invited = r.adminInvited;
      });
      onDone(invited);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="mt-4">
      <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => void submit(e)}>
        <h2 className="text-lg font-semibold sm:col-span-2">Set up a company</h2>
        {text('registeredName', 'Registered name')}
        {text('tradeName', 'Trade name (optional)')}
        {text('tin', 'TIN (9 digits)', { hint: 'The head office is branch 00000.' })}
        {text('rdoCode', 'RDO code')}
        {text('addressLine', 'Address')}
        {text('barangay', 'Barangay (optional)')}
        {text('city', 'City or municipality')}
        {text('province', 'Province')}
        {text('zip', 'ZIP code')}
        <label className="flex items-center gap-2 self-end pb-2 text-sm">
          <input
            type="checkbox"
            checked={f.vatRegistered}
            onChange={(e) => setF({ ...f, vatRegistered: e.target.checked })}
          />
          VAT-registered
        </label>
        <Field
          label="First administrator's email"
          type="email"
          value={f.adminEmail}
          onChange={(e) => setF({ ...f, adminEmail: e.target.value })}
        />
        {text('adminName', "First administrator's name")}
        <div className="sm:col-span-2">
          <ErrorBox error={error} />
        </div>
        <div className="flex justify-end gap-2 sm:col-span-2">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? 'Setting up…' : 'Set up and invite'}
          </Button>
        </div>
      </form>
      {stepUpDialog}
    </Card>
  );
}

function ChangeAccess({
  company,
  onClose,
  onDone,
}: {
  company: CompanyRow;
  onClose: () => void;
  onDone: () => void;
}) {
  const [mode, setMode] = useState<CompanyRow['accessMode']>(company.accessMode);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const { withStepUp, stepUpDialog } = useStepUp();

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await withStepUp(async () => {
        await post(`/api/platform/companies/${company.id}/access`, {
          accessMode: mode,
          reason,
        });
      });
      onDone();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open title={`Access for ${company.name}`} onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(e) => void submit(e)}>
        <Select
          label="Access"
          value={mode}
          onChange={(e) => setMode(e.target.value as CompanyRow['accessMode'])}
        >
          {Object.entries(ACCESS).map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </Select>
        <p className="text-sm">{ACCESS_EFFECT[mode]}</p>
        <Field
          label="Reason (the client sees it in their audit trail)"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          minLength={5}
          maxLength={300}
        />
        <ErrorBox error={error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy || mode === company.accessMode}>
            Change access
          </Button>
        </div>
      </form>
      {stepUpDialog}
    </Dialog>
  );
}

// ───────────────────────────── status ─────────────────────────────

interface Status {
  database: { ok: boolean; ms: number };
  indicators: {
    key: string;
    company: string | null;
    status: string;
    lastOkAt: string | null;
    lastErrorAt: string | null;
    updatedAt: string;
  }[];
  queues: { batches: Record<string, number>; transmissions: Record<string, number> };
  alerts: {
    id: string;
    company: string | null;
    type: string;
    severity: string;
    message: string;
    createdAt: string;
    acknowledged: boolean;
  }[];
}

function Counts({ title, counts }: { title: string; counts: Record<string, number> }) {
  const entries = Object.entries(counts);
  return (
    <div>
      <h3 className="mb-1 text-sm font-semibold">{title}</h3>
      {entries.length === 0 ? (
        <p className="text-sm text-slate-500">None yet.</p>
      ) : (
        <ul className="text-sm">
          {entries.map(([status, n]) => (
            <li key={status}>
              {status}: {n}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function StatusPage() {
  const q = useQuery({
    queryKey: ['platform-status'],
    queryFn: () => get<Status>('/api/platform/status'),
    refetchInterval: 30_000,
  });
  const s = q.data;
  return (
    <>
      <PageTitle>System status</PageTitle>
      <ErrorBox error={q.error} />
      {s && (
        <div className="grid gap-4">
          <Card>
            <p className="text-sm">
              Database: {s.database.ok ? 'answering' : 'not answering'} ({s.database.ms} ms)
            </p>
            <div className="mt-3 grid gap-4 sm:grid-cols-2">
              <Counts title="BIR batches" counts={s.queues.batches} />
              <Counts title="Transmissions" counts={s.queues.transmissions} />
            </div>
          </Card>
          <Card className="overflow-x-auto">
            <h2 className="mb-2 font-semibold">Open alerts, every company</h2>
            {s.alerts.length === 0 ? (
              <p className="text-sm text-slate-500">No open alerts.</p>
            ) : (
              <table className="w-full text-left text-sm">
                <Head cols={['Severity', 'Company', 'Alert', 'Raised', 'Seen']} />
                <tbody>
                  {s.alerts.map((a) => (
                    <tr key={a.id} className="border-t border-slate-100">
                      <td className={td}>{a.severity}</td>
                      <td className={td}>{a.company ?? 'The server'}</td>
                      <td className={td}>{a.message}</td>
                      <td className={td}>{formatDateTime(a.createdAt)}</td>
                      <td className={td}>{a.acknowledged ? 'Yes' : 'No'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
          <Card className="overflow-x-auto">
            <h2 className="mb-2 font-semibold">Indicators</h2>
            <table className="w-full text-left text-sm">
              <Head
                cols={['Company', 'Indicator', 'State', 'Last good', 'Last problem', 'Updated']}
              />
              <tbody>
                {s.indicators.map((i) => (
                  <tr key={`${i.company}${i.key}`} className="border-t border-slate-100">
                    <td className={td}>{i.company ?? 'The server'}</td>
                    <td className={td}>{i.key.split(':')[0]}</td>
                    <td className={td}>{i.status}</td>
                    <td className={td}>{formatDateTime(i.lastOkAt)}</td>
                    <td className={td}>{formatDateTime(i.lastErrorAt)}</td>
                    <td className={td}>{formatDateTime(i.updatedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {s.indicators.length === 0 && (
              <p className="py-2 text-sm text-slate-500">Nothing reported yet.</p>
            )}
          </Card>
        </div>
      )}
    </>
  );
}

// ───────────────────────────── backups ─────────────────────────────

interface BackupRun {
  id: string;
  kind: string;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  sizeBytes: number | null;
  sha256: string | null;
  error: string | null;
}

const size = (n: number | null) =>
  n === null
    ? '—'
    : n < 1_048_576
      ? `${Math.ceil(n / 1024)} KB`
      : `${(n / 1_048_576).toFixed(1)} MB`;

function RunsTable({ rows }: { rows: BackupRun[] }) {
  return (
    <table className="w-full text-left text-sm">
      <Head cols={['Kind', 'State', 'Started', 'Finished', 'Size', 'Checksum', 'Problem']} />
      <tbody>
        {rows.map((r) => (
          <tr key={r.id} className="border-t border-slate-100">
            <td className={td}>{r.kind}</td>
            <td className={td}>{r.status}</td>
            <td className={td}>{formatDateTime(r.startedAt)}</td>
            <td className={td}>{formatDateTime(r.finishedAt)}</td>
            <td className={td}>{size(r.sizeBytes)}</td>
            <td className={`${td} font-mono`} title={r.sha256 ?? ''}>
              {r.sha256 ? r.sha256.slice(0, 12) : '—'}
            </td>
            <td className={td}>{r.error ?? ''}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function BackupsPage() {
  const q = useQuery({
    queryKey: ['platform-backups'],
    queryFn: () => get<{ lastGood: BackupRun[]; runs: BackupRun[] }>('/api/platform/backups'),
    refetchInterval: 60_000,
  });
  return (
    <>
      <PageTitle>Backups</PageTitle>
      <ErrorBox error={q.error} />
      {q.data && (
        <div className="grid gap-4">
          <Card className="overflow-x-auto">
            <h2 className="mb-2 font-semibold">Last good backup of each kind</h2>
            {q.data.lastGood.length === 0 ? (
              <p className="text-sm text-slate-500">No backup has finished yet.</p>
            ) : (
              <RunsTable rows={q.data.lastGood} />
            )}
          </Card>
          <Card className="overflow-x-auto">
            <h2 className="mb-2 font-semibold">Recent runs</h2>
            {q.data.runs.length === 0 ? (
              <p className="text-sm text-slate-500">No runs yet.</p>
            ) : (
              <RunsTable rows={q.data.runs} />
            )}
            <p className="mt-2 text-sm text-slate-500">
              Restores are run on the server, from its backup runbook.
            </p>
          </Card>
        </div>
      )}
    </>
  );
}

// ───────────────────────────── support access ─────────────────────────────

type GrantState = 'pending' | 'active' | 'ended' | 'expired' | 'declined' | 'revoked';

interface Grant {
  id: string;
  company: string;
  companyId: string;
  staff: string;
  ticketRef: string;
  reason: string;
  minutes: number;
  approvedBy: string | null;
  state: GrantState;
  requestedAt: string;
  startsAt: string | null;
  endsAt: string | null;
  mine: boolean;
  canApprove: boolean;
  canRevoke: boolean;
  canOpen: boolean;
}

const GRANT_STATE: Record<GrantState, string> = {
  pending: 'Waiting for a second person',
  active: 'Open',
  ended: 'Ended',
  expired: 'Not approved in time',
  declined: 'Declined',
  revoked: 'Ended early',
};

export function SupportPage() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const switchContext = useSwitchContext();
  const me = useMe();
  const canRequest = me.data?.platform?.permissions.includes('platform.support_grant.request');
  const list = useQuery({
    queryKey: ['platform-grants'],
    queryFn: () => get<Grant[]>('/api/platform/support/grants'),
    refetchInterval: 20_000,
  });
  const { withStepUp, stepUpDialog } = useStepUp();
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [ending, setEnding] = useState<Grant | null>(null);
  const [asking, setAsking] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ['platform-grants'] });

  async function approve(g: Grant) {
    setError(null);
    setNotice(null);
    try {
      await withStepUp(async () => {
        await post(`/api/platform/support/grants/${g.id}/approve`);
      });
      setNotice(`Approved. ${g.staff} can now go into ${g.company} until the time runs out.`);
      await refresh();
    } catch (e) {
      setError(e);
    }
  }

  async function open(g: Grant) {
    setError(null);
    try {
      await post(`/api/platform/support/grants/${g.id}/open`);
      await switchContext();
      void navigate('/');
    } catch (e) {
      setError(e);
    }
  }

  return (
    <>
      <PageTitle
        actions={
          canRequest && (
            <Button
              onClick={() => {
                setNotice(null);
                setAsking(true);
              }}
            >
              Ask for access
            </Button>
          )
        }
      >
        Support access
      </PageTitle>
      <p className="mb-3 text-sm text-slate-600">
        Looking into a client's company needs a ticket and a second person's approval. It lasts the
        time asked, lets you look but not change anything, and shows in the client's audit trail.
      </p>
      {notice && <Notice>{notice}</Notice>}
      <ErrorBox error={error ?? list.error} />
      {asking && (
        <RequestAccess
          onClose={() => setAsking(false)}
          onDone={() => {
            setAsking(false);
            setNotice('Requested. A second person has to approve it.');
            void refresh();
          }}
        />
      )}
      {list.data && (
        <Card className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <Head
              cols={['Company', 'Asked by', 'Ticket', 'Why', 'State', 'Approved by', 'Until', '']}
            />
            <tbody>
              {list.data.map((g) => (
                <tr key={g.id} className="border-t border-slate-100">
                  <td className={td}>{g.company}</td>
                  <td className={td}>{g.mine ? 'You' : g.staff}</td>
                  <td className={td}>{g.ticketRef}</td>
                  <td className={td}>
                    {g.reason} ({g.minutes} min)
                  </td>
                  <td className={td}>{GRANT_STATE[g.state]}</td>
                  <td className={td}>{g.approvedBy ?? '—'}</td>
                  <td className={td}>{formatDateTime(g.endsAt)}</td>
                  <td className={`${td} flex flex-wrap gap-1`}>
                    {g.canApprove && <Button onClick={() => void approve(g)}>Approve</Button>}
                    {g.canOpen && <Button onClick={() => void open(g)}>Go into the company</Button>}
                    {g.canRevoke && (
                      <Button variant="secondary" onClick={() => setEnding(g)}>
                        {g.state === 'active' ? 'End now' : g.mine ? 'Withdraw' : 'Decline'}
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {list.data.length === 0 && (
            <p className="py-2 text-sm text-slate-500">No requests yet.</p>
          )}
        </Card>
      )}
      {ending && (
        <ConfirmDialog
          open
          danger
          title={ending.state === 'active' ? 'End this access now?' : 'Withdraw this request?'}
          message={
            ending.state === 'active'
              ? `${ending.staff} will be put out of ${ending.company} at once.`
              : `The request for ${ending.company} will be closed without access being given.`
          }
          confirmLabel={ending.state === 'active' ? 'End access' : 'Close request'}
          onConfirm={async () => {
            await post(`/api/platform/support/grants/${ending.id}/revoke`);
            await refresh();
          }}
          onClose={() => setEnding(null)}
        />
      )}
      {stepUpDialog}
    </>
  );
}

function RequestAccess({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const companies = useQuery({
    queryKey: ['platform-choices', q],
    queryFn: () =>
      get<{ id: string; name: string; tin: string }[]>(
        `/api/platform/support/companies${q ? `?q=${encodeURIComponent(q)}` : ''}`,
      ),
  });
  const [companyId, setCompanyId] = useState('');
  const [ticketRef, setTicketRef] = useState('');
  const [reason, setReason] = useState('');
  const [minutes, setMinutes] = useState('60');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await post('/api/platform/support/grants', {
        companyId: companyId || companies.data?.[0]?.id,
        ticketRef,
        reason,
        minutes: Number(minutes),
      });
      onDone();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => void submit(e)}>
        <h2 className="text-lg font-semibold sm:col-span-2">Ask for access to a company</h2>
        <div className="flex items-end gap-2">
          <Field
            label="Find the company"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Button variant="secondary" onClick={() => setQ(search.trim())}>
            Search
          </Button>
        </div>
        <Select label="Company" value={companyId} onChange={(e) => setCompanyId(e.target.value)}>
          {companies.data?.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name} ({c.tin})
            </option>
          ))}
        </Select>
        <Field label="Ticket" value={ticketRef} onChange={(e) => setTicketRef(e.target.value)} />
        <Field
          label="Minutes (15 to 240)"
          type="number"
          min={15}
          max={240}
          value={minutes}
          onChange={(e) => setMinutes(e.target.value)}
        />
        <div className="sm:col-span-2">
          <Field
            label="Why you need to look"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </div>
        <div className="sm:col-span-2">
          <ErrorBox error={error} />
        </div>
        <div className="flex justify-end gap-2 sm:col-span-2">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy || companies.data?.length === 0}>
            Ask for access
          </Button>
        </div>
      </form>
    </Card>
  );
}

// ───────────────────────────── release ─────────────────────────────

export function ReleasePage() {
  const q = useQuery({
    queryKey: ['platform-version'],
    queryFn: () =>
      get<{ name: string; version: string; release: string; mode: string }>(
        '/api/platform/version',
      ),
  });
  return (
    <>
      <PageTitle>Release</PageTitle>
      <ErrorBox error={q.error} />
      {q.data && (
        <Card>
          <dl className="grid max-w-sm grid-cols-2 gap-2 text-sm">
            <dt className="text-slate-500">Software</dt>
            <dd>{q.data.name}</dd>
            <dt className="text-slate-500">Version</dt>
            <dd>{q.data.version}</dd>
            <dt className="text-slate-500">Release</dt>
            <dd>{q.data.release}</dd>
            <dt className="text-slate-500">Mode</dt>
            <dd>{q.data.mode === 'B' ? 'Subscription service' : 'Installed at the client'}</dd>
          </dl>
          <p className="mt-3 text-sm text-slate-500">
            Earlier releases are not listed here yet; each change of version is in the platform
            audit trail.
          </p>
        </Card>
      )}
    </>
  );
}
