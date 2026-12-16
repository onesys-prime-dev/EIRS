import { AsyncLocalStorage } from 'node:async_hooks';
import type { Permission } from '@eirs/shared';

export interface AuthState {
  sessionHash: Buffer<ArrayBuffer>;
  user: { id: string; email: string; name: string };
  mfaPassed: boolean;
  csrfSecret: Buffer<ArrayBuffer>;
  stepUpAt: Date | null;
  companyId: string | null;
  roleCode: string | null;
  /** Set when the membership limits the user to one branch (branch-scoped permissions). */
  branchId: string | null;
  permissions: ReadonlySet<Permission>;
}

export interface RequestContext {
  requestId: string;
  ip: string | null;
  userAgent: string | null;
  auth?: AuthState;
}

export const requestContext = new AsyncLocalStorage<RequestContext>();

export function ctx(): RequestContext {
  const c = requestContext.getStore();
  if (!c) throw new Error('No request context');
  return c;
}

export function auth(): AuthState {
  const a = ctx().auth;
  if (!a) throw new Error('Not signed in');
  return a;
}

/** The active company of the signed-in user; the guard guarantees it on permission routes. */
export function companyId(): string {
  const id = auth().companyId;
  if (!id) throw new Error('No active company');
  return id;
}

/** Audit actor fields for the current request. */
export function actor() {
  const c = ctx();
  const a = c.auth;
  return {
    actorType: 'user' as const,
    actorId: a?.user.id ?? null,
    actorName: a ? `${a.user.name} <${a.user.email}>` : 'anonymous',
    roleCode: a?.roleCode ?? null,
    ip: c.ip,
    userAgent: c.userAgent,
    requestId: c.requestId,
  };
}
