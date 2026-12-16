/**
 * Our list of licences: who bought what, until when, and which installation uses it. A JSON file
 * is enough for the number of clients we expect; it holds no invoice data.
 */
import type { KeyObject } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { signLicense } from '@eirs/crypto';

export interface LicenseRecord {
  licenseId: string;
  customer: string;
  plan: string;
  maxBranches: number;
  issuedAt: string;
  paidUntil: string;
  cancelled: boolean;
  /** Set by the first check; a second installation is then refused. */
  installationId: string | null;
  lastSeenAt: string | null;
  lastVersion: string | null;
}

export class LicenseBook {
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly path: string) {}

  async all(): Promise<LicenseRecord[]> {
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- the operator's data file
      return JSON.parse(await readFile(this.path, 'utf8')) as LicenseRecord[];
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw e;
    }
  }

  /** One change at a time, written whole, so the file is never half written. */
  async change<T>(edit: (records: LicenseRecord[]) => T): Promise<T> {
    const done = this.writing.then(async () => {
      const records = await this.all();
      const result = edit(records);
      const temp = `${this.path}.tmp`;
      // eslint-disable-next-line security/detect-non-literal-fs-filename
      await writeFile(temp, JSON.stringify(records, null, 2), { mode: 0o600 });
      // eslint-disable-next-line security/detect-non-literal-fs-filename
      await rename(temp, this.path);
      return result;
    });
    this.writing = done.then(
      () => undefined,
      () => undefined,
    );
    return done;
  }
}

export function signRecord(key: KeyObject, r: LicenseRecord): string {
  return signLicense(key, {
    licenseId: r.licenseId,
    customer: r.customer,
    plan: r.plan,
    maxBranches: r.maxBranches,
    issuedAt: r.issuedAt,
    expiresAt: r.paidUntil,
    ...(r.installationId && { installationId: r.installationId }),
  });
}
