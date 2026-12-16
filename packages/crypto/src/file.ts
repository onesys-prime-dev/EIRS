/**
 * Encryption of whole files at rest, as they are written (SEC-CR-2): AES-256-GCM with the field
 * key ring. A file is bound to what it is through the additional data, so one file cannot be put
 * in another's place.
 *
 * Layout: [magic "EIRSF1"][key version uint16 BE][nonce 12][ciphertext][tag 16]
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { Transform, type Readable, type TransformCallback } from 'node:stream';
import type { KeyRing } from './field.js';

const MAGIC = Buffer.from('EIRSF1');
const HEADER = MAGIC.length + 2 + 12;
const TAG = 16;

export function encryptFileStream(ring: KeyRing, binding: string): Transform {
  const nonce = randomBytes(12);
  const header = Buffer.alloc(HEADER);
  MAGIC.copy(header);
  header.writeUInt16BE(ring.active, MAGIC.length);
  nonce.copy(header, MAGIC.length + 2);
  const cipher = createCipheriv('aes-256-gcm', ring.key(ring.active), nonce, {
    authTagLength: TAG,
  });
  cipher.setAAD(Buffer.from(binding));
  let started = false;
  const start = (t: Transform) => {
    if (!started) t.push(header);
    started = true;
  };
  return new Transform({
    transform(chunk: Buffer, _encoding, done: TransformCallback) {
      start(this);
      done(null, cipher.update(chunk));
    },
    flush(done: TransformCallback) {
      start(this);
      this.push(cipher.final());
      done(null, cipher.getAuthTag());
    },
  });
}

/**
 * The plain bytes of an encrypted file. The tag is only checked when the last byte has been read,
 * so a caller that must not pass on altered data checks the file's own hash first.
 */
export async function decryptFileStream(
  ring: KeyRing,
  binding: string,
  path: string,
): Promise<Readable> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the caller builds the path from IDs
  const { size } = await stat(path);
  if (size < HEADER + TAG) throw new Error('The encrypted file is too short');
  const header = Buffer.alloc(HEADER);
  const tag = Buffer.alloc(TAG);
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  const file = await open(path, 'r');
  try {
    await file.read(header, 0, HEADER, 0);
    await file.read(tag, 0, TAG, size - TAG);
  } finally {
    await file.close();
  }
  if (!header.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('Not an encrypted file');
  const decipher = createDecipheriv(
    'aes-256-gcm',
    ring.key(header.readUInt16BE(MAGIC.length)),
    header.subarray(MAGIC.length + 2),
    { authTagLength: TAG },
  );
  decipher.setAAD(Buffer.from(binding));
  decipher.setAuthTag(tag);
  if (size === HEADER + TAG) {
    decipher.end();
    return decipher;
  }
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  const body = createReadStream(path, { start: HEADER, end: size - TAG - 1 });
  body.on('error', (e) => decipher.destroy(e));
  return body.pipe(decipher);
}
