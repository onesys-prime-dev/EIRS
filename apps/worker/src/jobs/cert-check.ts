/**
 * cert-check (daily): warns before a TLS certificate ends. The database certificate lasts five
 * years and a self-signed web certificate 90 days; nothing else tells anyone. Only public
 * certificates are read, never keys. Alerts: 30 days left SEV-3, 7 days or less (or ended) SEV-2.
 */
import { readFile } from 'node:fs/promises';
import { X509Certificate } from 'node:crypto';
import type { PrismaClient } from '@eirs/db';
import { raiseAlert, resolveAlerts } from '../bir/alerts.js';

const DAY = 86_400_000;

export interface CertFile {
  name: string;
  path: string;
}

/** `name=path,name=path` from the settings. */
export function parseCertFiles(value: string | undefined): CertFile[] {
  return (value ?? '')
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const i = p.indexOf('=');
      if (i < 1) throw new Error('CERT_CHECK_FILES must be name=path,name=path');
      return { name: p.slice(0, i), path: p.slice(i + 1) };
    });
}

export interface CertResult {
  name: string;
  daysLeft: number | null;
  state: 'ok' | 'soon' | 'urgent' | 'ended' | 'unreadable';
}

export async function runCertCheck(
  db: PrismaClient,
  files: CertFile[],
  now = new Date(),
): Promise<CertResult[]> {
  const results: CertResult[] = [];
  for (const f of files) {
    let validTo: Date | null = null;
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- path from the operator's settings
      validTo = new Date(new X509Certificate(await readFile(f.path)).validTo);
      if (Number.isNaN(validTo.getTime())) validTo = null;
    } catch {
      validTo = null;
    }
    if (!validTo) {
      results.push({ name: f.name, daysLeft: null, state: 'unreadable' });
      await raiseAlert(db, {
        companyId: null,
        type: 'certificate_expiry',
        severity: 'SEV3',
        message: `The ${f.name} certificate could not be read, so its end date is not being watched.`,
        dedupeKey: `certificate_expiry:${f.name}:unreadable:${now.toISOString().slice(0, 7)}`,
        now,
      });
      continue;
    }
    const daysLeft = Math.floor((validTo.getTime() - now.getTime()) / DAY);
    const state =
      daysLeft < 0 ? 'ended' : daysLeft <= 7 ? 'urgent' : daysLeft <= 30 ? 'soon' : 'ok';
    results.push({ name: f.name, daysLeft, state });
    if (state === 'ok') continue;
    await raiseAlert(db, {
      companyId: null,
      type: 'certificate_expiry',
      severity: state === 'soon' ? 'SEV3' : 'SEV2',
      message:
        state === 'ended'
          ? `The ${f.name} certificate has ended.`
          : `The ${f.name} certificate ends in ${daysLeft} days.`,
      // One alert per certificate and warning level (a renewed certificate has a new end date).
      dedupeKey: `certificate_expiry:${f.name}:${validTo.toISOString().slice(0, 10)}:${state}`,
      detail: { validTo: validTo.toISOString() },
      now,
    });
  }
  // Nothing left to warn about: close the open ones.
  if (results.every((r) => r.state === 'ok')) {
    await resolveAlerts(db, null, 'certificate_expiry', now);
  }
  return results;
}
