/**
 * The signed licence file of a client-installed EIRS (system-design §11.2): Ed25519 by our
 * licence server, checked offline with the public key built into the release.
 *
 *   EIRS1.<base64url JSON>.<base64url signature over "EIRS1.<base64url JSON>">
 */
import { sign, verify, type KeyObject } from 'node:crypto';

export interface LicenseData {
  licenseId: string;
  customer: string;
  plan: string;
  maxBranches: number;
  issuedAt: string;
  expiresAt: string;
  /** Set once the licence is bound to one installation. */
  installationId?: string;
}

const PREFIX = 'EIRS1';

export function signLicense(privateKey: KeyObject, data: LicenseData): string {
  const body = `${PREFIX}.${Buffer.from(JSON.stringify(data)).toString('base64url')}`;
  return `${body}.${sign(null, Buffer.from(body), privateKey).toString('base64url')}`;
}

const text = (v: unknown, max = 200): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= max;
const time = (v: unknown): v is string => text(v, 40) && !Number.isNaN(Date.parse(v));

/** The licence in a file, or null if it is not a genuine, complete one. */
export function readLicense(publicKey: KeyObject, file: string): LicenseData | null {
  const [prefix, payload, signature, extra] = file.trim().split('.');
  if (prefix !== PREFIX || !payload || !signature || extra !== undefined) return null;
  const genuine = verify(
    null,
    Buffer.from(`${prefix}.${payload}`),
    publicKey,
    Buffer.from(signature, 'base64url'),
  );
  if (!genuine) return null;
  let d: Partial<LicenseData>;
  try {
    d = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Partial<LicenseData>;
  } catch {
    return null;
  }
  const complete =
    text(d.licenseId, 50) &&
    text(d.customer) &&
    text(d.plan, 50) &&
    Number.isInteger(d.maxBranches) &&
    d.maxBranches! > 0 &&
    time(d.issuedAt) &&
    time(d.expiresAt) &&
    (d.installationId === undefined || text(d.installationId, 64));
  return complete ? (d as LicenseData) : null;
}
