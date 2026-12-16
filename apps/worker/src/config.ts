import { readFileSync } from 'node:fs';
import { createPrivateKey, createPublicKey, type KeyObject } from 'node:crypto';
import { isAbsolute, resolve } from 'node:path';
import { KeyRing } from '@eirs/crypto';
import { loadEnv, repoRoot, requireEnv } from '@eirs/db';

/** Worker settings. Key material is read from files, never from the database (SEC-CR). */
export interface WorkerConfig {
  database?: string;
  mode: 'A' | 'B';
  /** To read webhook signing secrets. */
  fieldKeys: KeyRing;
  /** Where anchors are written outside the database (SEC-AL-3). */
  anchorDir: string;
  anchorKey: { id: string; privateKey: KeyObject; publicKey: KeyObject };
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
  return {
    database: process.env.DB_TARGET === 'test' ? process.env.DB_TEST_NAME : process.env.DB_NAME,
    mode: process.env.EIRS_MODE === 'B' ? 'B' : 'A',
    fieldKeys: KeyRing.fromEnv(
      process.env.FIELD_ENCRYPTION_KEYS ?? process.env.FIELD_ENCRYPTION_KEY,
      process.env.FIELD_ENCRYPTION_ACTIVE,
    ),
    anchorDir: fromRepo(process.env.AUDIT_ANCHOR_DIR ?? './var/anchors'),
    anchorKey: loadAnchorKey(
      fromRepo(requireEnv('AUDIT_ANCHOR_KEY_FILE')),
      process.env.AUDIT_ANCHOR_KEY_ID ?? 'anchor-1',
    ),
  };
}
