/**
 * Whether a licence still allows new documents. A lapse makes companies read-only: viewing and
 * export keep working, and nothing is ever switched off from outside.
 */
export type LicenseStatus = 'valid' | 'grace' | 'lapsed';

/** How long an unreachable licence server is forgiven after the last check that succeeded. */
export const LICENSE_GRACE_MS = 30 * 86_400_000;

export interface LicenseFacts {
  expiresAt: Date;
  /** Last time the file was loaded or the server renewed it. */
  lastCheckOkAt: Date | null;
  /** The server answered that the licence is not renewed: that is not "unreachable". */
  refusedAt: Date | null;
}

export function licenseStatus(l: LicenseFacts | null, now = new Date()): LicenseStatus {
  if (!l) return 'lapsed';
  if (now <= l.expiresAt) return 'valid';
  const forgiven =
    !l.refusedAt &&
    l.lastCheckOkAt !== null &&
    now.getTime() - l.lastCheckOkAt.getTime() <= LICENSE_GRACE_MS;
  return forgiven ? 'grace' : 'lapsed';
}
