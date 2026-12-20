import { SetMetadata } from '@nestjs/common';
import type { ApiAction, Permission } from '@eirs/shared';

/**
 * Every route declares exactly one access rule. A route with none is refused by the guard and
 * fails the route test (SEC-AZ-1, deny by default).
 */
export const ACCESS = 'eirs:access';

export type Access =
  | { kind: 'public' }
  /** Signed in with a password, two-step not yet done (two-step screens, logout). */
  | { kind: 'partial' }
  /** Fully signed in; no company permission needed (profile, switch company). */
  | { kind: 'session' }
  /** The client API: an API key, not a person. Null: any valid key. */
  | { kind: 'apiKey'; action: ApiAction | null }
  | { kind: 'permission'; permission: Permission; stepUp: boolean; allowReadOnly: boolean }
  /** Our own staff (Mode B only): a platform permission, no company needed. */
  | { kind: 'platform'; permission: Permission; stepUp: boolean };

export const Public = () => SetMetadata(ACCESS, { kind: 'public' } satisfies Access);
export const PartialSession = () => SetMetadata(ACCESS, { kind: 'partial' } satisfies Access);
export const SessionOnly = () => SetMetadata(ACCESS, { kind: 'session' } satisfies Access);
export const ApiKey = (action: ApiAction | null) =>
  SetMetadata(ACCESS, { kind: 'apiKey', action } satisfies Access);
export const RequirePlatform = (permission: Permission, opts: { stepUp?: boolean } = {}) =>
  SetMetadata(ACCESS, {
    kind: 'platform',
    permission,
    stepUp: opts.stepUp ?? false,
  } satisfies Access);
export const RequirePermission = (
  permission: Permission,
  /** allowReadOnly: for actions that only take access away, such as revoking a key. */
  opts: { stepUp?: boolean; allowReadOnly?: boolean } = {},
) =>
  SetMetadata(ACCESS, {
    kind: 'permission',
    permission,
    stepUp: opts.stepUp ?? false,
    allowReadOnly: opts.allowReadOnly ?? false,
  } satisfies Access);
