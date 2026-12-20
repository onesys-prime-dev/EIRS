import { AsyncLocalStorage } from 'node:async_hooks';
import type { ApiAction, Permission } from '@eirs/shared';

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
  /** Our own staff (Mode B): their platform role and its permissions. Null for client users. */
  platform: { roleCode: string; permissions: ReadonlySet<Permission> } | null;
  /** Set while a staff member is inside a client company through an approved support grant. */
  supportGrantId: string | null;
}

export interface ApiClientState {
  id: string;
  name: string;
  keyId: string;
  companyId: string;
  branchId: string;
  environment: 'test' | 'live';
  actions: ReadonlySet<ApiAction>;
  expiresAt: Date;
}

export interface RequestContext {
  requestId: string;
  ip: string | null;
  userAgent: string | null;
  auth?: AuthState;
  /** Set instead of `auth` for calls with an API key. */
  apiClient?: ApiClientState;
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

/** The API key of a client API call; the guard guarantees it on those routes. */
export function apiClient(): ApiClientState {
  const a = ctx().apiClient;
  if (!a) throw new Error('Not an API call');
  return a;
}

/** The company of this request: the signed-in user's choice, or the API key's. */
export function companyId(): string {
  const id = ctx().apiClient?.companyId ?? auth().companyId;
  if (!id) throw new Error('No active company');
  return id;
}

/** Audit actor fields for the current request. */
export function actor() {
  const c = ctx();
  const a = c.auth;
  if (c.apiClient) {
    return {
      actorType: 'api_client' as const,
      actorId: c.apiClient.id,
      actorName: `API key ${c.apiClient.name} (${c.apiClient.keyId})`,
      roleCode: 'api_client',
      ip: c.ip,
      userAgent: c.userAgent,
      requestId: c.requestId,
    };
  }
  return {
    actorType: a?.platform ? ('staff' as const) : ('user' as const),
    actorId: a?.user.id ?? null,
    actorName: a ? `${a.user.name} <${a.user.email}>` : 'anonymous',
    roleCode: a?.roleCode ?? a?.platform?.roleCode ?? null,
    supportGrantId: a?.supportGrantId ?? null,
    ip: c.ip,
    userAgent: c.userAgent,
    requestId: c.requestId,
  };
}
