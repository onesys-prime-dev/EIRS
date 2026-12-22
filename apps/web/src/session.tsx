import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Navigate, Outlet, useLocation } from 'react-router';
import { type ApiError, get, type Me, type Version } from './api';

export function useMe() {
  return useQuery<Me, ApiError>({
    queryKey: ['me'],
    queryFn: () => get<Me>('/api/me'),
    retry: false,
  });
}

export function useVersion() {
  return useQuery<Version>({
    queryKey: ['version'],
    queryFn: () => get<Version>('/api/version'),
    staleTime: Infinity,
  });
}

/** The company this session works in: the user's own, or the one staff were let into. */
export function activeCompany(me: Me | undefined) {
  if (!me) return undefined;
  const own = me.memberships.find((m) => m.companyId === me.activeCompanyId);
  if (own) return own;
  const s = me.support;
  if (!s || s.companyId !== me.activeCompanyId) return undefined;
  return {
    companyId: s.companyId,
    companyName: s.companyName,
    accessMode: s.accessMode,
    sandbox: s.sandbox,
    role: me.role ?? '',
    branchId: null,
  };
}

/** Hides what the user may not do. The server checks every action again (api-and-screens §5). */
export function useCan() {
  const me = useMe();
  const perms = new Set(me.data?.permissions ?? []);
  return (permission: string) => perms.has(permission);
}

/** Clears every cached query: used after sign-in, sign-out and company switch. */
export function useResetCache() {
  const qc = useQueryClient();
  return () => qc.clear();
}

/**
 * For staff going into a client's company or back out, with the same session: drops everything
 * cached about the other company but asks again who this is, so a banner that stays on screen
 * between the two sees the change (clearing the cache would leave it reading the old answer).
 */
export function useSwitchContext() {
  const qc = useQueryClient();
  return async () => {
    qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'me' });
    await qc.invalidateQueries({ queryKey: ['me'] });
  };
}

/** Signed in with two-step done; otherwise to the right sign-in screen. */
export function RequireSession() {
  const me = useMe();
  const loc = useLocation();
  if (me.isPending) return <p className="p-6 text-sm text-slate-500">Loading…</p>;
  if (me.error) {
    if (me.error.code === 'AUTH_MFA_REQUIRED') return <Navigate to="/login/mfa" replace />;
    return <Navigate to="/login" replace state={{ from: loc.pathname }} />;
  }
  return <Outlet />;
}

/** A company is chosen; otherwise the chooser. */
export function RequireCompany() {
  const me = useMe();
  // Our own staff have no company of their own: they start in the platform console.
  if (!me.data?.activeCompanyId) {
    return <Navigate to={me.data?.platform ? '/platform' : '/choose-company'} replace />;
  }
  return <Outlet />;
}

/** Our own staff only; the API refuses everyone else anyway. */
export function RequireStaff() {
  const me = useMe();
  if (!me.data?.platform) return <p className="p-6 text-sm">Page not found.</p>;
  return <Outlet />;
}

/** One platform permission, as RequirePermission is for a company's. */
export function RequirePlatformPermission({ permission }: { permission: string }) {
  const me = useMe();
  if (!me.data?.platform?.permissions.includes(permission)) {
    return <p className="p-6 text-sm">You do not have permission to open this page.</p>;
  }
  return <Outlet />;
}

/** Shows the page only with the permission (the API refuses it anyway). */
export function RequirePermission({ permission }: { permission: string }) {
  const can = useCan();
  if (!can(permission)) {
    return <p className="p-6 text-sm">You do not have permission to open this page.</p>;
  }
  return <Outlet />;
}
