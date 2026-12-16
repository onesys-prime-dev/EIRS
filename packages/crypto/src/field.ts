import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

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
   */
  static fromEnv(value: string | undefined, active?: string): KeyRing {
    if (!value) throw new Error('Field encryption key is not set');
    const map = new Map<number, Buffer<ArrayBuffer>>();
    if (!value.includes(':')) {
      map.set(1, Buffer.from(value, 'base64'));
    } else {
      for (const part of value.split(',')) {
        const [v, k] = part.split(':');
        map.set(Number(v), Buffer.from(k ?? '', 'base64'));
      }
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
