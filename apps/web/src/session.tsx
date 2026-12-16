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
  if (!me.data?.activeCompanyId) return <Navigate to="/choose-company" replace />;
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
