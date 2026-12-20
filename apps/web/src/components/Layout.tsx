import { useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router';
import { errorText, post } from '../api';
import { useCan, useMe, useResetCache, useVersion } from '../session';
import { BirBadge } from '../pages/bir';
import { Sidebar } from './Sidebar';
import { Button, Dialog } from './ui';

const ROLE_NAMES: Record<string, string> = {
  client_admin: 'Client admin',
  encoder: 'Encoder / cashier',
  accountant: 'Accountant',
  auditor: 'Auditor',
};

export function roleName(code: string | null | undefined): string {
  return code ? (ROLE_NAMES[code] ?? code) : '—';
}

const LICENCE_STATUS = {
  valid: 'Current',
  grace: 'Expired; still usable while the licence server cannot be reached',
  lapsed: 'Lapsed: read-only',
};

export function VersionLine() {
  const v = useVersion();
  if (!v.data) return null;
  return (
    <span>
      {v.data.name} {v.data.version} · release {v.data.release}
    </span>
  );
}

export function AboutDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const v = useVersion();
  const license = useMe().data?.license;
  return (
    <Dialog open={open} title="About" onClose={onClose}>
      <dl className="grid grid-cols-2 gap-2 text-sm">
        <dt className="text-slate-500">Software</dt>
        <dd>{v.data?.name ?? '—'}</dd>
        <dt className="text-slate-500">Version</dt>
        <dd>{v.data?.version ?? '—'}</dd>
        <dt className="text-slate-500">Release</dt>
        <dd>{v.data?.release ?? '—'}</dd>
        <dt className="text-slate-500">Mode</dt>
        <dd>{v.data?.mode === 'B' ? 'Subscription service' : 'Installed at the client'}</dd>
        <dt className="text-slate-500">Licence</dt>
        <dd>{license ? LICENCE_STATUS[license] : 'Covered by the subscription'}</dd>
      </dl>
      <div className="flex justify-end">
        <Button variant="secondary" onClick={onClose}>
          Close
        </Button>
      </div>
    </Dialog>
  );
}

export function Layout() {
  const me = useMe();
  const can = useCan();
  const navigate = useNavigate();
  const reset = useResetCache();
  const [about, setAbout] = useState(false);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const data = me.data!;

  async function switchCompany(companyId: string) {
    setSwitchError(null);
    try {
      await post('/api/me/company', { companyId });
      reset();
      void navigate('/');
    } catch (e) {
      setSwitchError(errorText(e));
    }
  }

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
      {data.memberships.find((m) => m.companyId === data.activeCompanyId)?.sandbox && (
        <p
          role="note"
          className="bg-red-700 px-4 py-1 text-center text-sm font-semibold text-white"
        >
          TEST AREA: nothing made here is a real invoice.
        </p>
      )}
      {data.memberships.find((m) => m.companyId === data.activeCompanyId)?.accessMode ===
        'read_only' && (
        <p role="note" className="bg-amber-100 px-4 py-1 text-center text-sm text-amber-900">
          {data.license === 'lapsed' ? 'The licence has lapsed. ' : ''}This company is read-only:
          you can view and export, but not make or change records.
        </p>
      )}
      <header className="flex flex-wrap items-center gap-4 border-b border-slate-200 bg-white px-4 py-2">
        <span className="font-semibold">EIRS</span>
        {data.memberships.length > 1 ? (
          <label className="flex items-center gap-2 text-sm">
            <span className="sr-only">Company</span>
            <select
              className="rounded border border-slate-300 px-2 py-1"
              value={data.activeCompanyId ?? ''}
              onChange={(e) => void switchCompany(e.target.value)}
            >
              {data.memberships.map((m) => (
                <option key={m.companyId} value={m.companyId}>
                  {m.companyName}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <span className="text-sm">{data.memberships[0]?.companyName}</span>
        )}
        {switchError && <span className="text-sm text-red-700">{switchError}</span>}
        {can('invoice.view') && <BirBadge />}
        <span className="ml-auto text-sm text-slate-600">
          {data.user.name} · {roleName(data.role)}
        </span>
        <NavLink to="/me" className="text-sm text-blue-700 underline">
          My profile
        </NavLink>
        <button
          type="button"
          className="text-sm text-blue-700 underline"
          onClick={() => setAbout(true)}
        >
          About
        </button>
        <Button variant="secondary" onClick={() => void logout()}>
          Sign out
        </Button>
      </header>
      <div className="flex flex-1">
        <Sidebar />
        <main className="min-w-0 flex-1 p-6">
          <Outlet />
        </main>
      </div>
      <footer className="border-t border-slate-200 bg-white px-4 py-2 pb-16 text-xs text-slate-500 md:pb-2">
        <VersionLine />
      </footer>
      <AboutDialog open={about} onClose={() => setAbout(false)} />
    </div>
  );
}
