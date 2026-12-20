/**
 * Master key for the field-encryption keys (security-baseline KM-2; docs/key-rotation.md).
 *
 *   make-master          prints a new master key (base64). Keep it in a file apart from the settings.
 *   wrap                 reads FIELD_ENCRYPTION_KEYS (plain, "1:<base64>,2:<base64>" or one key) and
 *                        FIELD_MASTER_KEY_FILE, prints the same list with every key wrapped.
 *   check                opens the ring the way the server does and says how many keys it holds.
 *
 * Nothing here touches the database, and nothing prints a plain key except make-master.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { keyRingFromEnv, wrapDataKey } from '@eirs/crypto';

const [command] = process.argv.slice(2);

function master(): Buffer {
  const file = process.env.FIELD_MASTER_KEY_FILE;
  if (!file) throw new Error('FIELD_MASTER_KEY_FILE is not set');
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- path from the operator's settings
  return Buffer.from(readFileSync(file, 'utf8').trim(), 'base64');
}

if (command === 'make-master') {
  console.log(randomBytes(32).toString('base64'));
} else if (command === 'wrap') {
  const value = process.env.FIELD_ENCRYPTION_KEYS ?? process.env.FIELD_ENCRYPTION_KEY;
  if (!value) throw new Error('FIELD_ENCRYPTION_KEYS is not set');
  const m = master();
  const entries = value.includes(':')
    ? value
        .split(',')
        .map((p) => [Number(p.slice(0, p.indexOf(':'))), p.slice(p.indexOf(':') + 1)] as const)
    : ([[1, value]] as const);
  console.log(
    entries
      .map(([v, k]) => {
        if (k.startsWith('w1.')) throw new Error(`Key ${v} is already wrapped`);
        return `${v}:${wrapDataKey(m, v, Buffer.from(k, 'base64'))}`;
      })
      .join(','),
  );
} else if (command === 'check') {
  const ring = keyRingFromEnv(process.env);
  console.log(`Field keys open. Active version ${ring.active}.`);
} else {
  console.error('Use: make-master | wrap | check');
  process.exit(2);
}
