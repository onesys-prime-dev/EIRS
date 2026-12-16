/**
 * Starts the fake BIR server for a developer PC or staging: `pnpm --filter @eirs/fake-bir dev`.
 * Reads the same BIR_* settings the app uses, so the app's credentials work against it.
 */
import { createPublicKey, generateKeyPairSync } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeBir } from './server.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const envFile = resolve(repoRoot, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

if (process.env.NODE_ENV === 'production') {
  console.error('The fake BIR server must never run in production.');
  process.exit(1);
}

function need(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`${name} is not set (see .env.example)`);
    process.exit(1);
  }
  return v;
}

const fromRoot = (p: string) => resolve(repoRoot, p);

// BIR's own key pair: made once on this PC, kept in keys/ (ignored by git).
const birKeyFile = fromRoot(process.env.FAKE_BIR_PRIVATE_KEY_FILE ?? 'keys/fake-bir-private.pem');
const birPubFile = fromRoot(process.env.BIR_PUBLIC_KEY_FILE ?? 'keys/fake-bir-public.pem');
// Paths come from local configuration only.
/* eslint-disable security/detect-non-literal-fs-filename */
if (!existsSync(birKeyFile)) {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  writeFileSync(birKeyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  console.log(`Made the fake BIR key pair in ${birKeyFile}`);
}
const birPrivateKeyPem = readFileSync(birKeyFile, 'utf8');
writeFileSync(
  birPubFile,
  createPublicKey(birPrivateKeyPem).export({ type: 'spki', format: 'pem' }),
);

const taxpayerPublicKey = createPublicKey(
  readFileSync(fromRoot(need('BIR_JWS_PUBLIC_KEY_FILE')), 'utf8'),
);
/* eslint-enable security/detect-non-literal-fs-filename */

const autoProcess = process.env.FAKE_BIR_AUTO_PROCESS_MS;
const bir = new FakeBir({
  applications: [
    {
      accreditationId: need('BIR_ACCREDITATION_ID'),
      applicationId: need('BIR_APPLICATION_ID'),
      appKey: need('BIR_APP_KEY'),
      userId: need('BIR_USER_ID'),
      password: need('BIR_PASSWORD'),
      eisKeys: new Map([[need('BIR_EIS_KEY_ID'), taxpayerPublicKey]]),
    },
  ],
  registeredTins: (process.env.FAKE_BIR_REGISTERED_TINS ?? '').split(',').filter(Boolean),
  birPrivateKeyPem,
  sandboxIntervalMs: Number(process.env.FAKE_BIR_SANDBOX_INTERVAL_MS ?? 10_000),
  autoProcessMs: autoProcess === 'manual' ? null : Number(autoProcess ?? 0),
  log: (l) => console.log(`[fake-bir] ${new Date().toISOString()} ${l}`),
});

const port = await bir.listen(Number(process.env.FAKE_BIR_PORT ?? 4000));
console.log(`Fake BIR EIS listening on http://127.0.0.1:${port} (control API: /__control/state)`);

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => void bir.close().then(() => process.exit(0)));
}
