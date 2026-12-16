import { SetMetadata } from '@nestjs/common';
import type { Permission } from '@eirs/shared';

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
  | { kind: 'permission'; permission: Permission; stepUp: boolean };

export const Public = () => SetMetadata(ACCESS, { kind: 'public' } satisfies Access);
export const PartialSession = () => SetMetadata(ACCESS, { kind: 'partial' } satisfies Access);
export const SessionOnly = () => SetMetadata(ACCESS, { kind: 'session' } satisfies Access);
export const RequirePermission = (permission: Permission, opts: { stepUp?: boolean } = {}) =>
  SetMetadata(ACCESS, {
    kind: 'permission',
    permission,
    stepUp: opts.stepUp ?? false,
  } satisfies Access);
