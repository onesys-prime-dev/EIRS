import QRCode from 'qrcode';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { del, get, post, type SessionRow } from '../api';
import {
  Button,
  Card,
  ErrorBox,
  Field,
  Notice,
  PageTitle,
  ShownOnce,
  formatDateTime,
  useStepUp,
} from '../components/ui';
import { addPasskey, passkeysSupported } from '../passkeys';
import { useMe } from '../session';

const PasswordForm = z
  .object({
    currentPassword: z.string().min(1, 'Enter your current password'),
    newPassword: z.string().min(12, 'At least 12 characters').max(128),
    confirm: z.string(),
  })
  .refine((v) => v.newPassword === v.confirm, {
    message: 'The passwords do not match',
    path: ['confirm'],
  });

interface PasskeyRow {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
}

/** Passkeys as a second way to do the second step. The authenticator app stays. */
/** Replace the authenticator app. The old one keeps working until a code from the new one is confirmed. */
function ChangeAuthenticator() {
  const { withStepUp, stepUpDialog } = useStepUp();
  const [setup, setSetup] = useState<{ qr: string; secret: string; pending: string } | null>(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState(false);

  function start() {
    setError(null);
    setDone(false);
    withStepUp(async () => {
      const r = await post<{ otpauthUri: string; secret: string; pending: string }>(
        '/api/me/mfa/change',
      );
      setSetup({
        qr: await QRCode.toDataURL(r.otpauthUri, { margin: 1, width: 200 }),
        secret: r.secret,
        pending: r.pending,
      });
    }).catch(setError);
  }

  function confirm() {
    setError(null);
    withStepUp(async () => {
      const r = await post<{ recoveryCodes: string[] }>('/api/me/mfa/change/confirm', {
        pending: setup!.pending,
        code: code.trim(),
      });
      setCodes(r.recoveryCodes.join('  '));
      setSetup(null);
      setCode('');
      setDone(true);
    }).catch(setError);
  }

  return (
    <Card>
      <h2 className="mb-3 font-semibold">Authenticator app</h2>
      <ErrorBox error={error} />
      {done && <Notice>Your authenticator was changed. Your other sessions were ended.</Notice>}
      {!setup ? (
        <div className="flex flex-col gap-2 text-sm">
          <p>
            Changing your phone? Set up the new authenticator here while the old one still works. If
            you have lost the old one, ask your administrator to reset it.
          </p>
          <div>
            <Button variant="secondary" onClick={start}>
              Change authenticator
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-3 text-sm">
          <p>Scan this with the new authenticator app, then enter the 6-digit code it shows.</p>
          <img
            src={setup.qr}
            alt="QR code for the new authenticator app"
            width={200}
            height={200}
          />
          <details>
            <summary className="cursor-pointer text-blue-700">Cannot scan? Enter this key</summary>
            <code className="break-all">{setup.secret}</code>
          </details>
          <Field
            label="Code from the new app"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
          <div className="flex gap-2">
            <Button onClick={confirm} disabled={code.trim().length !== 6}>
              Confirm change
            </Button>
            <Button variant="secondary" onClick={() => setSetup(null)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      <ShownOnce value={codes} onClose={() => setCodes(null)} />
      {stepUpDialog}
    </Card>
  );
}

function Passkeys() {
  const qc = useQueryClient();
  const list = useQuery({
    queryKey: ['passkeys'],
    queryFn: () => get<PasskeyRow[]>('/api/me/passkeys'),
  });
  const { withStepUp, stepUpDialog } = useStepUp();
  const [name, setName] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const change = (run: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    withStepUp(async () => {
      await run();
      await qc.invalidateQueries({ queryKey: ['passkeys'] });
    })
      .catch(setError)
      .finally(() => setBusy(false));
  };
  return (
    <Card>
      <h2 className="mb-1 font-semibold">Passkeys</h2>
      <p className="mb-3 text-sm text-slate-600">
        A passkey (your computer’s screen lock, your phone or a security key) can be used instead of
        the code. It only works on this site, so a copy of the sign-in page cannot steal it.
      </p>
      <ErrorBox error={list.error ?? error} />
      {list.data?.length ? (
        <ul className="mb-3 text-sm">
          {list.data.map((k) => (
            <li
              key={k.id}
              className="flex items-center justify-between gap-3 border-t border-slate-100 py-2"
            >
              <span>
                <span className="font-medium">{k.name}</span>
                <span className="text-slate-500">
                  {' '}
                  · added {formatDateTime(k.createdAt)} · last used {formatDateTime(k.lastUsedAt)}
                </span>
              </span>
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => change(() => del(`/api/me/passkeys/${k.id}`))}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mb-3 text-sm text-slate-500">No passkeys yet.</p>
      )}
      {passkeysSupported() ? (
        <form
          className="flex max-w-sm items-end gap-2"
          onSubmit={(ev) => {
            ev.preventDefault();
            change(async () => {
              await addPasskey(name.trim());
              setName('');
            });
          }}
        >
          <Field
            label="Name for the new passkey"
            value={name}
            maxLength={60}
            onChange={(e) => setName(e.target.value)}
            required
          />
          <Button type="submit" disabled={busy || !name.trim()}>
            Add passkey
          </Button>
        </form>
      ) : (
        <p className="text-sm text-slate-500">This browser or address cannot use passkeys.</p>
      )}
      {stepUpDialog}
    </Card>
  );
}

export function MePage() {
  const me = useMe();
  const qc = useQueryClient();
  const sessions = useQuery({
    queryKey: ['sessions'],
    queryFn: () => get<SessionRow[]>('/api/me/sessions'),
  });
  const end = useMutation({
    mutationFn: (id: string) => del(`/api/me/sessions/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['sessions'] }),
  });
  const [changed, setChanged] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const f = useForm<z.infer<typeof PasswordForm>>({ resolver: zodResolver(PasswordForm) });
  const u = me.data?.user;

  return (
    <>
      <PageTitle>My profile</PageTitle>
      <div className="grid max-w-3xl gap-4">
        <Card>
          <dl className="grid grid-cols-[10rem_1fr] gap-2 text-sm">
            <dt className="text-slate-500">Name</dt>
            <dd>{u?.name}</dd>
            <dt className="text-slate-500">Email</dt>
            <dd>{u?.email}</dd>
            <dt className="text-slate-500">Two-step verification</dt>
            <dd>{u?.mfaEnabled ? 'On' : 'Off'}</dd>
            <dt className="text-slate-500">Last sign-in</dt>
            <dd>{formatDateTime(u?.lastLoginAt)}</dd>
          </dl>
        </Card>

        <Card>
          <h2 className="mb-3 font-semibold">Change password</h2>
          {changed && <Notice>Your password was changed. Your other sessions were ended.</Notice>}
          <form
            className="mt-2 grid max-w-sm gap-3"
            noValidate
            onSubmit={f.handleSubmit(async (v) => {
              setError(null);
              setChanged(false);
              try {
                await post('/api/me/password', {
                  currentPassword: v.currentPassword,
                  newPassword: v.newPassword,
                });
                f.reset();
                setChanged(true);
                await qc.invalidateQueries({ queryKey: ['sessions'] });
              } catch (e) {
                setError(e);
              }
            })}
          >
            <Field
              label="Current password"
              type="password"
              autoComplete="current-password"
              {...f.register('currentPassword')}
              error={f.formState.errors.currentPassword?.message}
            />
            <Field
              label="New password"
              type="password"
              autoComplete="new-password"
              hint="At least 12 characters; common passwords are refused."
              {...f.register('newPassword')}
              error={f.formState.errors.newPassword?.message}
            />
            <Field
              label="Repeat the new password"
              type="password"
              autoComplete="new-password"
              {...f.register('confirm')}
              error={f.formState.errors.confirm?.message}
            />
            <ErrorBox error={error} />
            <Button type="submit" disabled={f.formState.isSubmitting}>
              Change password
            </Button>
          </form>
        </Card>

        <ChangeAuthenticator />

        <Passkeys />

        <Card>
          <h2 className="mb-3 font-semibold">Where you are signed in</h2>
          <ErrorBox error={sessions.error ?? end.error} />
          <table className="w-full text-left text-sm">
            <thead className="text-slate-500">
              <tr>
                <th className="py-1">Started</th>
                <th>Last active</th>
                <th>IP address</th>
                <th>Browser</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {sessions.data?.map((s) => (
                <tr key={s.id} className="border-t border-slate-100">
                  <td className="py-2">{formatDateTime(s.createdAt)}</td>
                  <td>{formatDateTime(s.lastSeenAt)}</td>
                  <td>{s.ip ?? '—'}</td>
                  <td className="max-w-48 truncate" title={s.userAgent ?? ''}>
                    {s.userAgent ?? '—'}
                  </td>
                  <td className="text-right">
                    {s.current ? (
                      <span className="text-slate-500">This one</span>
                    ) : (
                      <Button
                        variant="secondary"
                        disabled={end.isPending}
                        onClick={() => end.mutate(s.id)}
                      >
                        End
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </div>
    </>
  );
}
