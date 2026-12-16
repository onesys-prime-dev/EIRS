import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { get, patch, post, type RolesMatrix, type UserRow } from '../api';
import { roleName } from '../components/Layout';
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
import { useCan, useMe } from '../session';
import { useBranches } from './company';

const ROLE_CODES = ['client_admin', 'accountant', 'auditor', 'encoder'] as const;

const InviteForm = z.object({
  email: z.string().trim().toLowerCase().email('Enter a valid email'),
  name: z.string().trim().min(1, 'Enter the name').max(255),
  role: z.enum(ROLE_CODES),
  branchId: z.string().transform((v) => (v ? v : null)),
});
type InviteIn = z.input<typeof InviteForm>;

function BranchOptions() {
  const branches = useBranches();
  return (
    <>
      <option value="">All branches</option>
      {branches.data
        ?.filter((b) => b.status === 'active')
        .map((b) => (
          <option key={b.id} value={b.id}>
            {b.branchCode} {b.name}
          </option>
        ))}
    </>
  );
}

function InviteDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [error, setError] = useState<unknown>(null);
  const f = useForm<InviteIn, unknown, z.output<typeof InviteForm>>({
    resolver: zodResolver(InviteForm),
    defaultValues: { email: '', name: '', role: 'encoder', branchId: '' },
  });
  const e = f.formState.errors;
  return (
    <Dialog open={open} title="Invite a user" onClose={onClose}>
      <form
        className="grid gap-3"
        noValidate
        onSubmit={f.handleSubmit(async (v) => {
          setError(null);
          try {
            await post('/api/users/invite', v);
            await qc.invalidateQueries({ queryKey: ['users'] });
            f.reset();
            onClose();
          } catch (err) {
            setError(err);
          }
        })}
      >
        <Field label="Email" type="email" {...f.register('email')} error={e.email?.message} />
        <Field label="Name" {...f.register('name')} error={e.name?.message} />
        <Select label="Role" {...f.register('role')}>
          {ROLE_CODES.map((r) => (
            <option key={r} value={r}>
              {roleName(r)}
            </option>
          ))}
        </Select>
        <Select label="Branch" {...f.register('branchId')}>
          <BranchOptions />
        </Select>
        <p className="text-sm text-slate-600">
          They get an email with a link to set their password (valid 72 hours).
        </p>
        <ErrorBox error={error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={f.formState.isSubmitting}>
            Send invitation
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function EditDialog({ user, onClose }: { user: UserRow | null; onClose: () => void }) {
  const qc = useQueryClient();
  const { withStepUp, stepUpDialog } = useStepUp();
  const [role, setRole] = useState('');
  const [branchId, setBranchId] = useState<string | undefined>(undefined);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const shownRole = role || user?.role || '';
  const shownBranch = branchId ?? user?.branchId ?? '';
  return (
    <>
      <Dialog
        open={user !== null}
        title={`Change role of ${user?.name ?? ''}`}
        onClose={() => {
          setRole('');
          setBranchId(undefined);
          setError(null);
          onClose();
        }}
      >
        <Select label="Role" value={shownRole} onChange={(e) => setRole(e.target.value)}>
          {ROLE_CODES.map((r) => (
            <option key={r} value={r}>
              {roleName(r)}
            </option>
          ))}
        </Select>
        <Select label="Branch" value={shownBranch} onChange={(e) => setBranchId(e.target.value)}>
          <BranchOptions />
        </Select>
        <p className="text-sm text-slate-600">
          Changing a role needs your password and a new code.
        </p>
        <ErrorBox error={error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            disabled={busy}
            onClick={() => {
              setBusy(true);
              setError(null);
              const body: { role: string; branchId?: string | null } = { role: shownRole };
              if (branchId !== undefined) body.branchId = branchId || null;
              withStepUp(async () => {
                await patch(`/api/users/${user!.userId}`, body);
              })
                .then(async () => {
                  await qc.invalidateQueries({ queryKey: ['users'] });
                  setRole('');
                  setBranchId(undefined);
                  onClose();
                })
                .catch(setError)
                .finally(() => setBusy(false));
            }}
          >
            Save
          </Button>
        </div>
      </Dialog>
      {stepUpDialog}
    </>
  );
}

type Pending = { kind: 'deactivate' | 'reactivate' | 'reset-mfa'; user: UserRow };

export function UsersPage() {
  const can = useCan();
  const me = useMe();
  const qc = useQueryClient();
  const users = useQuery({ queryKey: ['users'], queryFn: () => get<UserRow[]>('/api/users') });
  const roles = useQuery({ queryKey: ['roles'], queryFn: () => get<RolesMatrix>('/api/roles') });
  const branches = useBranches();
  const { withStepUp, stepUpDialog } = useStepUp();
  const [inviting, setInviting] = useState(false);
  const [editing, setEditing] = useState<UserRow | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const manage = can('user.manage');
  const branchName = (id: string | null) => {
    if (!id) return 'All';
    const b = branches.data?.find((x) => x.id === id);
    return b ? `${b.branchCode} ${b.name}` : '—';
  };

  async function downloadReview() {
    const r = await get<{
      rows: (UserRow & { inactiveOver90Days: boolean })[];
      generatedAt: string;
    }>('/api/users/access-review');
    const head = [
      'Name',
      'Email',
      'Role',
      'Branch',
      'Membership',
      'Two-step',
      'Last sign-in',
      'Inactive over 90 days',
    ];
    const esc = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
    // Cells starting with = + - @ are prefixed so spreadsheets do not run them as formulas.
    const cell = (s: string) => esc(/^[=+\-@]/.test(s) ? `'${s}` : s);
    const lines = [
      head,
      ...r.rows.map((x) => [
        x.name,
        x.email,
        roleName(x.role),
        branchName(x.branchId),
        x.membershipStatus,
        x.mfaEnabled ? 'on' : 'off',
        x.lastLoginAt ?? '',
        x.inactiveOver90Days ? 'yes' : 'no',
      ]),
    ];
    const csv = lines.map((l) => l.map(cell).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `access-review-${r.generatedAt.slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const texts: Record<Pending['kind'], { title: string; message: string; label: string }> = {
    deactivate: {
      title: 'Deactivate this user?',
      message:
        'They can no longer open this company and their sessions in it end now. Nothing they did is deleted.',
      label: 'Deactivate',
    },
    reactivate: {
      title: 'Reactivate this user?',
      message: 'They can open this company again with their current role.',
      label: 'Reactivate',
    },
    'reset-mfa': {
      title: 'Reset two-step verification?',
      message:
        'Use this when they lost their phone. All their sessions end, and they set up the authenticator again at the next sign-in. You will confirm with your password and code.',
      label: 'Reset',
    },
  };

  return (
    <>
      <PageTitle
        actions={
          <>
            <Button variant="secondary" onClick={() => void downloadReview()}>
              Access review (CSV)
            </Button>
            {manage && <Button onClick={() => setInviting(true)}>Invite user</Button>}
          </>
        }
      >
        Users and roles
      </PageTitle>
      {notice && <Notice>{notice}</Notice>}
      <ErrorBox error={users.error} />
      <Card className="mt-3 overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="text-slate-500">
            <tr>
              <th className="py-1">Name</th>
              <th>Email</th>
              <th>Role</th>
              <th>Branch</th>
              <th>Status</th>
              <th>Two-step</th>
              <th>Last sign-in</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {users.data?.map((u) => {
              const self = u.userId === me.data?.user.id;
              const active = u.membershipStatus === 'active';
              return (
                <tr key={u.userId} className="border-t border-slate-100">
                  <td className="py-2">{u.name}</td>
                  <td>{u.email}</td>
                  <td>{roleName(u.role)}</td>
                  <td>{branchName(u.branchId)}</td>
                  <td>
                    {!active ? 'Deactivated' : u.userStatus === 'invited' ? 'Invited' : 'Active'}
                  </td>
                  <td>{u.mfaEnabled ? 'On' : 'Not set up'}</td>
                  <td>{formatDateTime(u.lastLoginAt)}</td>
                  <td className="flex flex-wrap justify-end gap-1 py-1">
                    {manage && !self && active && (
                      <>
                        <Button variant="secondary" onClick={() => setEditing(u)}>
                          Role
                        </Button>
                        {u.mfaEnabled && (
                          <Button
                            variant="secondary"
                            onClick={() => setPending({ kind: 'reset-mfa', user: u })}
                          >
                            Reset two-step
                          </Button>
                        )}
                        <Button
                          variant="secondary"
                          onClick={() => setPending({ kind: 'deactivate', user: u })}
                        >
                          Deactivate
                        </Button>
                      </>
                    )}
                    {manage && !active && (
                      <Button
                        variant="secondary"
                        onClick={() => setPending({ kind: 'reactivate', user: u })}
                      >
                        Reactivate
                      </Button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>

      <Card className="mt-6 overflow-x-auto">
        <h2 className="mb-1 font-semibold">What each role can do</h2>
        <p className="mb-3 text-sm text-slate-600">
          Fixed by EIRS; shown for review. ★ needs your password and code again. ◆ limited to the
          user's branch when one is set.
        </p>
        <ErrorBox error={roles.error} />
        {roles.data && (
          <table className="text-left text-sm">
            <thead className="text-slate-500">
              <tr>
                <th className="py-1 pr-4">Permission</th>
                {roles.data.roles.map((r) => (
                  <th key={r.code} className="px-2">
                    {r.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {roles.data.permissions.map((p) => (
                <tr key={p.code} className="border-t border-slate-100">
                  <td className="py-1 pr-4">
                    {p.description} {p.stepUp && '★'} {p.branchScoped && '◆'}
                  </td>
                  {roles.data.roles.map((r) => (
                    <td key={r.code} className="px-2 text-center">
                      {r.permissions.includes(p.code) ? (
                        <span aria-label="yes">✓</span>
                      ) : (
                        <span aria-label="no" className="text-slate-300">
                          ·
                        </span>
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      <InviteDialog open={inviting} onClose={() => setInviting(false)} />
      <EditDialog user={editing} onClose={() => setEditing(null)} />
      {stepUpDialog}
      <ConfirmDialog
        open={pending !== null}
        title={pending ? texts[pending.kind].title : ''}
        message={
          pending && (
            <>
              <strong>{pending.user.name}</strong> ({pending.user.email}).{' '}
              {texts[pending.kind].message}
            </>
          )
        }
        confirmLabel={pending ? texts[pending.kind].label : ''}
        danger={pending?.kind !== 'reactivate'}
        onClose={() => setPending(null)}
        onConfirm={async () => {
          const p = pending!;
          await withStepUp(async () => {
            await post(`/api/users/${p.user.userId}/${p.kind}`);
          });
          await qc.invalidateQueries({ queryKey: ['users'] });
          setNotice(`${texts[p.kind].label}: ${p.user.name}. The change is in the audit trail.`);
        }}
      />
    </>
  );
}
