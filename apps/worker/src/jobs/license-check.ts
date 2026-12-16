/**
 * license-check (daily, client-installed servers): asks our licence server for a renewed file.
 * It sends the licence ID, the software version and the installation ID, and nothing else
 * (SEC-MA-3). If the server cannot be reached the current file keeps working for its grace
 * period.
 */
import type { KeyObject } from 'node:crypto';
import { readLicense } from '@eirs/crypto';
import type { PrismaClient } from '@eirs/db';
import { licenseStatus, type LicenseStatus } from '@eirs/shared';

export interface LicenseCheckOptions {
  publicKey: KeyObject;
  /** Our licence server, over HTTPS. */
  serverUrl: string;
  installationId: string;
  version: string;
  fetch?: typeof fetch;
  now?: () => Date;
}

export interface LicenseCheckResult {
  outcome: 'no_license' | 'renewed' | 'refused' | 'unreachable' | 'bad_answer';
  status: LicenseStatus;
}

const TIMEOUT_MS = 10_000;
const MAX_ANSWER = 10_000;

export async function runLicenseCheck(
  db: PrismaClient,
  opts: LicenseCheckOptions,
): Promise<LicenseCheckResult> {
  const now = opts.now?.() ?? new Date();
  const row = await db.license.findFirst({ orderBy: { id: 'desc' } });
  if (!row) return { outcome: 'no_license', status: 'lapsed' };

  let outcome: LicenseCheckResult['outcome'];
  let file = row.licenseFile;
  let lastCheckOkAt = row.lastCheckOkAt;
  let refusedAt = row.refusedAt;
  try {
    const res = await (opts.fetch ?? fetch)(new URL('/v1/check', opts.serverUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        licenseKey: row.licenseId,
        version: opts.version,
        installationId: opts.installationId,
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status === 200) {
      const answer = await res.text();
      const body = JSON.parse(answer.slice(0, MAX_ANSWER)) as { license?: unknown };
      const renewed =
        typeof body.license === 'string' ? readLicense(opts.publicKey, body.license) : null;
      // Only our signature counts, and only for this licence and this installation.
      const mine =
        renewed?.licenseId === row.licenseId &&
        (!renewed.installationId || renewed.installationId === opts.installationId);
      if (renewed && mine) {
        file = body.license as string;
        lastCheckOkAt = now;
        refusedAt = null;
        outcome = 'renewed';
      } else {
        outcome = 'bad_answer';
      }
    } else if (res.status === 403) {
      outcome = 'refused';
      refusedAt = refusedAt ?? now;
    } else {
      outcome = 'bad_answer';
    }
  } catch {
    outcome = 'unreachable';
  }

  const current = readLicense(opts.publicKey, file);
  const status = licenseStatus(
    current ? { expiresAt: new Date(current.expiresAt), lastCheckOkAt, refusedAt } : null,
    now,
  );
  await db.license.update({
    where: { id: row.id },
    data: {
      licenseFile: file,
      ...(current && { plan: current.plan, expiresAt: new Date(current.expiresAt) }),
      lastCheckAt: now,
      lastCheckOkAt,
      refusedAt,
      status,
    },
  });
  return { outcome, status };
}
