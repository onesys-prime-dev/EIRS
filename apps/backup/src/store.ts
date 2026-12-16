/**
 * The backup folder. Everything in it is encrypted with age to public keys whose private halves
 * are kept offline (SEC-BK-2), and nothing is ever written over or deleted (SEC-BK-3): each
 * object is a data file plus a small manifest written after it, so an interrupted run leaves a
 * file that no manifest names.
 */
/* eslint-disable security/detect-non-literal-fs-filename -- paths under the configured backup folder */
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import { Decrypter, Encrypter } from 'age-encryption';

export interface Manifest {
  /** Data file, relative to the manifest's folder. */
  file: string;
  size: number;
  /** Of the encrypted file. */
  sha256: string;
  createdAt: string;
}

export const stamp = (d = new Date()) => d.toISOString().replace(/[-:.]/g, '');

/** Encrypts a stream into a new file and says what was written. */
export async function seal(
  plain: Readable,
  recipients: string[],
  path: string,
): Promise<{ size: number; sha256: string }> {
  const age = new Encrypter();
  for (const r of recipients) age.addRecipient(r);
  await mkdir(dirname(path), { recursive: true });
  const cipher = await age.encrypt(Readable.toWeb(plain) as globalThis.ReadableStream<Uint8Array>);
  const hash = createHash('sha256');
  let size = 0;
  const measure = new Transform({
    transform(chunk: Buffer, _enc, done) {
      hash.update(chunk);
      size += chunk.length;
      done(null, chunk);
    },
  });
  await pipeline(
    Readable.fromWeb(cipher as ReadableStream<Uint8Array>),
    measure,
    createWriteStream(path, { flags: 'wx', mode: 0o600 }),
  );
  return { size, sha256: hash.digest('hex') };
}

export async function writeManifest<M extends Manifest>(path: string, m: M): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(m, null, 2)}\n`, { flag: 'wx' });
}

/** All manifests in a folder and below, as [folder, manifest]. */
export async function manifests<M extends Manifest>(dir: string): Promise<[string, M][]> {
  const names = await readdir(dir, { recursive: true }).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return [];
    throw e;
  });
  const out: [string, M][] = [];
  for (const name of names.filter((n) => n.endsWith('.json')).sort()) {
    const path = join(dir, name);
    out.push([dirname(path), JSON.parse(await readFile(path, 'utf8')) as M]);
  }
  return out;
}

export async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex');
}

/** Checks a backup file against its manifest, then returns its contents decrypted. */
export async function open(folder: string, m: Manifest, identity: string): Promise<Readable> {
  const path = join(folder, m.file);
  if ((await sha256File(path)) !== m.sha256) {
    throw new Error(`Checksum does not match: ${path}`);
  }
  const age = new Decrypter();
  age.addIdentity(identity);
  const plain = await age.decrypt(
    Readable.toWeb(createReadStream(path)) as globalThis.ReadableStream<Uint8Array>,
  );
  return Readable.fromWeb(plain as ReadableStream<Uint8Array>);
}
