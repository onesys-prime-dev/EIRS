import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { get, post } from '../api';
import { Button, Card, ErrorBox, Notice, PageTitle, formatDateTime } from '../components/ui';

interface License {
  enforced: boolean;
  status: 'valid' | 'grace' | 'lapsed';
  installationId: string;
  customer: string | null;
  licenseId: string | null;
  plan: string | null;
  maxBranches: number | null;
  expiresAt: string | null;
  lastCheckAt: string | null;
  lastCheckOkAt: string | null;
}

const STATUS = {
  valid: 'Current',
  grace: 'Expired. Still usable for up to 30 days while our licence server cannot be reached.',
  lapsed: 'Lapsed. Everything can be viewed and exported; no new documents can be made.',
};

export function LicensePage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['license'], queryFn: () => get<License>('/api/license') });
  const [file, setFile] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const l = q.data;

  async function load() {
    setError(null);
    setDone(false);
    setBusy(true);
    try {
      await post('/api/license', { license: file });
      setFile('');
      setDone(true);
      // The company may have just stopped being read-only.
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['license'] }),
        qc.invalidateQueries({ queryKey: ['me'] }),
      ]);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageTitle>Licence</PageTitle>
      <ErrorBox error={q.error ?? error} />
      {done && <Notice>The licence file was loaded.</Notice>}
      {l && (
        <div className="grid max-w-2xl gap-4">
          <Card>
            <dl className="grid grid-cols-[12rem_1fr] gap-2 text-sm">
              <dt className="text-slate-500">Status</dt>
              <dd>{STATUS[l.status]}</dd>
              <dt className="text-slate-500">Licensed to</dt>
              <dd>{l.customer ?? '—'}</dd>
              <dt className="text-slate-500">Licence ID</dt>
              <dd>{l.licenseId ?? '—'}</dd>
              <dt className="text-slate-500">Plan</dt>
              <dd>{l.plan ?? '—'}</dd>
              <dt className="text-slate-500">Branches covered</dt>
              <dd>{l.maxBranches ?? '—'}</dd>
              <dt className="text-slate-500">Expires</dt>
              <dd>{formatDateTime(l.expiresAt)}</dd>
              <dt className="text-slate-500">Last checked with us</dt>
              <dd>{formatDateTime(l.lastCheckAt)}</dd>
              <dt className="text-slate-500">Renewal last confirmed</dt>
              <dd>{formatDateTime(l.lastCheckOkAt)}</dd>
              <dt className="text-slate-500">Installation ID</dt>
              <dd className="font-mono break-all">{l.installationId}</dd>
            </dl>
          </Card>
          <Card>
            <label className="block text-sm font-medium" htmlFor="license-file">
              Load a licence file
            </label>
            <p className="mb-2 text-sm text-slate-600">
              Paste the whole text of the file we sent you. It is checked on this server.
            </p>
            <textarea
              id="license-file"
              rows={5}
              spellCheck={false}
              className="mb-3 w-full rounded border border-slate-300 p-2 font-mono text-xs"
              value={file}
              onChange={(e) => setFile(e.target.value)}
            />
            <Button disabled={busy || !file.trim()} onClick={() => void load()}>
              Load licence
            </Button>
          </Card>
        </div>
      )}
    </>
  );
}
