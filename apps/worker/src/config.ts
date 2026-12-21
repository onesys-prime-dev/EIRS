import { readFileSync } from 'node:fs';
import { createPrivateKey, createPublicKey, type KeyObject } from 'node:crypto';
import { isAbsolute, resolve } from 'node:path';
import { keyRingFromEnv, type KeyRing } from '@eirs/crypto';
import { loadEnv, repoRoot, requireEnv } from '@eirs/db';
import { parseCertFiles, type CertFile } from './jobs/cert-check.js';
import { birSettingsFromEnv, type BirSettings } from '@eirs/bir-adapter';

/** Worker settings. Key material is read from files, never from the database (SEC-CR). */
export interface WorkerConfig {
  database?: string;
  mode: 'A' | 'B';
  /** To read webhook signing secrets. */
  fieldKeys: KeyRing;
  /** Where anchors are written outside the database (SEC-AL-3). */
  anchorDir: string;
  anchorKey: { id: string; privateKey: KeyObject; publicKey: KeyObject };
  /** Client-installed servers only, and only when a licence server is set. */
  license: { publicKey: KeyObject; serverUrl: string; installationId: string } | null;
  version: string;
  /** The build (EIRS_RELEASE); 'dev' on a developer PC. */
  release?: string;
  /** Set on a server where backups run (BACKUP_CHECK=on). */
  backupCheck?: boolean;
  /** Certificates whose end date is watched (CERT_CHECK_FILES). */
  certFiles: CertFile[];
  /** Where BIR is reached, per environment. */
  bir: BirSettings;
}

function licenseSettings(mode: 'A' | 'B'): WorkerConfig['license'] {
  const keyFile = process.env.LICENSE_PUBLIC_KEY_FILE;
  const serverUrl = process.env.LICENSE_SERVER_URL;
  if (mode !== 'A' || !keyFile || !serverUrl) return null;
  if (!serverUrl.startsWith('https://')) throw new Error('LICENSE_SERVER_URL must be https');
  return {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- path from the operator's settings
    publicKey: createPublicKey(readFileSync(fromRepo(keyFile))),
    serverUrl,
    installationId: process.env.INSTALLATION_ID ?? 'development',
  };
}

export function fromRepo(p: string): string {
  return isAbsolute(p) ? p : resolve(repoRoot, p);
}

export function loadAnchorKey(file: string, id: string): WorkerConfig['anchorKey'] {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- path from the operator's settings
  const privateKey = createPrivateKey(readFileSync(file));
  if (privateKey.asymmetricKeyType !== 'ed25519')
    throw new Error('The audit anchor key must be Ed25519');
  return { id, privateKey, publicKey: createPublicKey(privateKey) };
}

export function loadWorkerConfig(): WorkerConfig {
  loadEnv();
  const mode = process.env.EIRS_MODE === 'B' ? 'B' : 'A';
  return {
    license: licenseSettings(mode),
    version: process.env.EIRS_VERSION ?? '0.1.0',
    release: process.env.EIRS_RELEASE ?? 'dev',
    backupCheck: process.env.BACKUP_CHECK === 'on',
    certFiles: parseCertFiles(process.env.CERT_CHECK_FILES),
    bir: birSettingsFromEnv(),
    database: process.env.DB_TARGET === 'test' ? process.env.DB_TEST_NAME : process.env.DB_NAME,
    mode,
    fieldKeys: keyRingFromEnv(process.env),
    anchorDir: fromRepo(process.env.AUDIT_ANCHOR_DIR ?? './var/anchors'),
    anchorKey: loadAnchorKey(
      fromRepo(requireEnv('AUDIT_ANCHOR_KEY_FILE')),
      process.env.AUDIT_ANCHOR_KEY_ID ?? 'anchor-1',
    ),
  };
}
