import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

/**
 * Field encryption (SEC-CR-2): AES-256-GCM, random 96-bit nonce per value, key version stored with
 * the value, and additional authenticated data that binds the value to its company, table, column
 * and row, so a value copied to another row or column will not decrypt.
 *
 * Stored layout (VARBINARY): [format 0x01][key version uint16 BE][nonce 12][ciphertext][tag 16]
 */
const FORMAT = 0x01;
const NONCE_LEN = 12;
const TAG_LEN = 16;
const HEADER_LEN = 1 + 2 + NONCE_LEN;

export interface FieldContext {
  /** Company ID, or 'platform' for values that belong to no company. */
  companyId: string;
  table: string;
  column: string;
  rowId: string;
}

export class KeyRing {
  private readonly keys = new Map<number, Buffer<ArrayBuffer>>();

  /**
   * @param keys   key version → 32-byte key
   * @param active version used for new values
   */
  constructor(
    keys: ReadonlyMap<number, Buffer<ArrayBuffer>>,
    readonly active: number,
  ) {
    for (const [v, k] of keys) {
      if (!Number.isInteger(v) || v < 1 || v > 0xffff) throw new RangeError(`Bad key version ${v}`);
      if (k.length !== 32) throw new RangeError(`Key version ${v} must be 32 bytes`);
      this.keys.set(v, Buffer.from(k));
    }
    if (!this.keys.has(active)) throw new RangeError(`Active key version ${active} is missing`);
  }

  /**
   * Parses "1:<base64>,2:<base64>" (FIELD_ENCRYPTION_KEYS) or a single base64 key (version 1).
   * With a master key (SEC-KM-2) every entry must be a wrapped key, "2:w1.<text>": the data keys
   * in the settings are then useless without the master key, which is kept apart from them.
   */
  static fromEnv(value: string | undefined, active?: string, master?: Buffer): KeyRing {
    if (!value) throw new Error('Field encryption key is not set');
    const map = new Map<number, Buffer<ArrayBuffer>>();
    const entries = value.includes(':')
      ? value.split(',').map((part) => {
          const i = part.indexOf(':');
          return [Number(part.slice(0, i)), part.slice(i + 1)] as const;
        })
      : ([[1, value]] as const);
    for (const [v, k] of entries) {
      const wrapped = k.startsWith(WRAPPED_PREFIX);
      if (master && !wrapped) {
        throw new Error(`Field key ${v} is not wrapped, but a master key is set. Wrap it first.`);
      }
      if (!master && wrapped) {
        throw new Error(`Field key ${v} is wrapped, but there is no master key.`);
      }
      map.set(v, master ? unwrapDataKey(master, v, k) : Buffer.from(k, 'base64'));
    }
    const act = active ? Number(active) : Math.max(...map.keys());
    return new KeyRing(map, act);
  }

  key(version: number): Buffer<ArrayBuffer> {
    const k = this.keys.get(version);
    if (!k) throw new Error(`Key version ${version} is not available`);
    return k;
  }
}

function aad(ctx: FieldContext): Buffer<ArrayBuffer> {
  for (const v of [ctx.companyId, ctx.table, ctx.column, ctx.rowId]) {
    if (!v || v.includes('|')) throw new Error('Invalid field context');
  }
  return Buffer.from(`${ctx.companyId}|${ctx.table}|${ctx.column}|${ctx.rowId}`, 'utf8');
}

export function encryptField(
  ring: KeyRing,
  plaintext: string,
  ctx: FieldContext,
): Buffer<ArrayBuffer> {
  const nonce = randomBytes(NONCE_LEN);
  const header = Buffer.alloc(3);
  header[0] = FORMAT;
  header.writeUInt16BE(ring.active, 1);
  const cipher = createCipheriv('aes-256-gcm', ring.key(ring.active), nonce, {
    authTagLength: TAG_LEN,
  });
  cipher.setAAD(Buffer.concat([header, aad(ctx)]));
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return Buffer.concat([header, nonce, ct, cipher.getAuthTag()]);
}

export function decryptField(ring: KeyRing, stored: Uint8Array, ctx: FieldContext): string {
  const buf = Buffer.from(stored);
  if (buf.length < HEADER_LEN + TAG_LEN || buf[0] !== FORMAT) {
    throw new Error('Not an encrypted field value');
  }
  const version = buf.readUInt16BE(1);
  const nonce = buf.subarray(3, HEADER_LEN);
  const tag = buf.subarray(buf.length - TAG_LEN);
  const ct = buf.subarray(HEADER_LEN, buf.length - TAG_LEN);
  const decipher = createDecipheriv('aes-256-gcm', ring.key(version), nonce, {
    authTagLength: TAG_LEN,
  });
  decipher.setAAD(Buffer.concat([buf.subarray(0, 3), aad(ctx)]));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}

/** Key version a stored value was encrypted with (for the re-encryption job, KM-2). */
export function fieldKeyVersion(stored: Uint8Array): number {
  return Buffer.from(stored).readUInt16BE(1);
}

// ---- master key (SEC-KM-2) --------------------------------------------------------------------

const WRAPPED_PREFIX = 'w1.';

function checkMaster(master: Buffer): void {
  if (master.length !== 32) throw new RangeError('The master key must be 32 bytes');
}

/** "w1." + base64url(nonce 12, encrypted key, tag 16). The version is bound as additional data. */
export function wrapDataKey(master: Buffer, version: number, key: Buffer): string {
  checkMaster(master);
  if (key.length !== 32) throw new RangeError('A data key must be 32 bytes');
  const nonce = randomBytes(NONCE_LEN);
  const cipher = createCipheriv('aes-256-gcm', master, nonce, { authTagLength: TAG_LEN });
  cipher.setAAD(Buffer.from(`eirs-data-key|${version}`, 'utf8'));
  const ct = Buffer.concat([cipher.update(key), cipher.final()]);
  return WRAPPED_PREFIX + Buffer.concat([nonce, ct, cipher.getAuthTag()]).toString('base64url');
}

export function unwrapDataKey(
  master: Buffer,
  version: number,
  wrapped: string,
): Buffer<ArrayBuffer> {
  checkMaster(master);
  const buf = Buffer.from(wrapped.slice(WRAPPED_PREFIX.length), 'base64url');
  if (buf.length !== NONCE_LEN + 32 + TAG_LEN) throw new Error(`Field key ${version} is damaged`);
  const decipher = createDecipheriv('aes-256-gcm', master, buf.subarray(0, NONCE_LEN), {
    authTagLength: TAG_LEN,
  });
  decipher.setAAD(Buffer.from(`eirs-data-key|${version}`, 'utf8'));
  decipher.setAuthTag(buf.subarray(buf.length - TAG_LEN));
  try {
    return Buffer.concat([
      decipher.update(buf.subarray(NONCE_LEN, buf.length - TAG_LEN)),
      decipher.final(),
    ]);
  } catch {
    // Wrong master key, or a key copied under another version number.
    throw new Error(`Field key ${version} cannot be unwrapped with this master key`);
  }
}

/**
 * The key ring from the server's settings: FIELD_ENCRYPTION_KEYS (or the older FIELD_ENCRYPTION_KEY),
 * FIELD_ENCRYPTION_ACTIVE and, when used, the master key as a file (FIELD_MASTER_KEY_FILE, base64).
 */
export function keyRingFromEnv(env: NodeJS.ProcessEnv): KeyRing {
  const file = env.FIELD_MASTER_KEY_FILE;
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- path from the operator's settings
  const master = file ? Buffer.from(readFileSync(file, 'utf8').trim(), 'base64') : undefined;
  return KeyRing.fromEnv(
    env.FIELD_ENCRYPTION_KEYS ?? env.FIELD_ENCRYPTION_KEY,
    env.FIELD_ENCRYPTION_ACTIVE,
    master,
  );
}
