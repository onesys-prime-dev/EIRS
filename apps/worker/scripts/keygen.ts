/**
 * Makes a development audit anchor key (Ed25519) in keys/, which git ignores. Never used outside
 * a developer PC: staging, production and Mode A installs make their own key at install time
 * (SEC-MA-2), and the key never leaves that server.
 */
/* eslint-disable security/detect-non-literal-fs-filename -- developer tool; the path comes from the developer */
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fromRepo } from '../src/config.js';

const file = fromRepo(process.argv[2] ?? './keys/dev-audit-anchor.pem');
if (existsSync(file)) {
  console.log(`Key already exists: ${file} (not replaced)`);
} else {
  const { privateKey } = generateKeyPairSync('ed25519');
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), {
    mode: 0o600,
    flag: 'wx',
  });
  console.log(`Wrote ${file}. Set AUDIT_ANCHOR_KEY_FILE to it in .env.`);
}
