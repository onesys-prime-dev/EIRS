import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { del, get, post, type SessionRow } from '../api';
import { roleName } from '../components/Layout';
import { Button, Card, ErrorBox, Field, Notice, PageTitle, formatDateTime } from '../components/ui';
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

export function HomePage() {
  const me = useMe();
  const m = me.data?.memberships.find((x) => x.companyId === me.data?.activeCompanyId);
  return (
    <>
      <PageTitle>Home</PageTitle>
      <Card>
        <p className="text-sm">
          Signed in to <strong>{m?.companyName}</strong> as {roleName(me.data?.role)}.
        </p>
        <p className="mt-2 text-sm text-slate-600">
          Sales, items waiting for BIR and alerts appear here from Step 5.
        </p>
      </Card>
    </>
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
