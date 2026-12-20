import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  KeyRing,
  blindIndex,
  canonicalJson,
  contentHash,
  createApiKey,
  decryptField,
  encryptField,
  fieldKeyVersion,
  normalizeTin,
  parseApiKey,
  unwrapDataKey,
  verifyApiKeySecret,
  wrapDataKey,
} from './index.js';

const ctx = { companyId: 'c1', table: 'customers', column: 'tin', rowId: 'r1' };
const ring = new KeyRing(new Map([[1, randomBytes(32)]]), 1);

describe('field encryption', () => {
  it('round-trips', () => {
    const enc = encryptField(ring, '123456789', ctx);
    expect(decryptField(ring, enc, ctx)).toBe('123456789');
  });

  it('does not contain the plaintext and uses a new nonce each time', () => {
    const a = encryptField(ring, '123456789', ctx);
    const b = encryptField(ring, '123456789', ctx);
    expect(a.equals(b)).toBe(false);
    expect(a.includes(Buffer.from('123456789'))).toBe(false);
  });

  it('will not decrypt in another row, column or company', () => {
    const enc = encryptField(ring, 'secret', ctx);
    for (const other of [
      { ...ctx, rowId: 'r2' },
      { ...ctx, column: 'name' },
      { ...ctx, companyId: 'c2' },
      { ...ctx, table: 'invoices' },
    ]) {
      expect(() => decryptField(ring, enc, other)).toThrow();
    }
  });

  it('detects tampering', () => {
    const enc = encryptField(ring, 'secret', ctx);
    enc[enc.length - 20]! ^= 1;
    expect(() => decryptField(ring, enc, ctx)).toThrow();
  });

  it('reads old key versions after rotation', () => {
    const k1 = randomBytes(32);
    const old = new KeyRing(new Map([[1, k1]]), 1);
    const enc = encryptField(old, 'x', ctx);
    const rotated = new KeyRing(
      new Map([
        [1, k1],
        [2, randomBytes(32)],
      ]),
      2,
    );
    expect(decryptField(rotated, enc, ctx)).toBe('x');
    expect(fieldKeyVersion(encryptField(rotated, 'x', ctx))).toBe(2);
  });

  it('parses keys from the environment', () => {
    const k = randomBytes(32).toString('base64');
    expect(KeyRing.fromEnv(k).active).toBe(1);
    expect(KeyRing.fromEnv(`1:${k},3:${k}`).active).toBe(3);
    expect(() => KeyRing.fromEnv('')).toThrow();
    expect(() => KeyRing.fromEnv(randomBytes(16).toString('base64'))).toThrow();
  });
});

describe('blind index', () => {
  it('matches on normalized TIN', () => {
    const key = randomBytes(32);
    expect(blindIndex(key, normalizeTin('123-456-789-000'))).toEqual(
      blindIndex(key, normalizeTin('123456789000')),
    );
  });
});

describe('canonical JSON', () => {
  it('sorts keys and has no spaces', () => {
    expect(canonicalJson({ b: '1', a: [true, null, { d: 2, c: 'x' }] })).toBe(
      '{"a":[true,null,{"c":"x","d":2}],"b":"1"}',
    );
  });

  it('gives the same hash whatever the key order', () => {
    expect(contentHash({ a: '1', b: '2' })).toEqual(contentHash({ b: '2', a: '1' }));
  });
});

describe('API keys', () => {
  it('creates, parses and verifies', () => {
    const pepper = randomBytes(32);
    const k = createApiKey('test', pepper);
    const p = parseApiKey(k.fullKey);
    expect(p).not.toBeNull();
    expect(p!.keyId).toBe(k.keyId);
    expect(verifyApiKeySecret(p!.secret, k.secretHash, pepper)).toBe(true);
    expect(verifyApiKeySecret(p!.secret + 'x', k.secretHash, pepper)).toBe(false);
    expect(verifyApiKeySecret(p!.secret, k.secretHash, randomBytes(32))).toBe(false);
  });

  it('rejects malformed keys', () => {
    expect(parseApiKey('eirs_prod_abc_def')).toBeNull();
    expect(parseApiKey('')).toBeNull();
  });
});

describe('master key (KM-2)', () => {
  const master = randomBytes(32);
  const data = randomBytes(32);

  it('wraps a data key and gets it back', () => {
    const w = wrapDataKey(master, 2, data);
    expect(w.startsWith('w1.')).toBe(true);
    expect(w).not.toContain(data.toString('base64'));
    expect(unwrapDataKey(master, 2, w).equals(data)).toBe(true);
  });

  it('does not unwrap with another master key, or under another version number', () => {
    const w = wrapDataKey(master, 2, data);
    expect(() => unwrapDataKey(randomBytes(32), 2, w)).toThrow(/cannot be unwrapped/);
    expect(() => unwrapDataKey(master, 3, w)).toThrow(/cannot be unwrapped/);
    expect(() => unwrapDataKey(master, 2, w.slice(0, -4))).toThrow();
  });

  it('builds a ring from wrapped keys, and refuses plain keys once a master key is set', () => {
    const k1 = randomBytes(32);
    const list = `1:${wrapDataKey(master, 1, k1)},2:${wrapDataKey(master, 2, data)}`;
    const r = KeyRing.fromEnv(list, '2', master);
    expect(r.active).toBe(2);
    const enc = encryptField(r, 'secret', ctx);
    expect(decryptField(KeyRing.fromEnv(list, '2', master), enc, ctx)).toBe('secret');
    expect(() => KeyRing.fromEnv(`1:${k1.toString('base64')}`, '1', master)).toThrow(/not wrapped/);
    expect(() => KeyRing.fromEnv(list, '2')).toThrow(/no master key/);
    expect(() => KeyRing.fromEnv(list, '2', randomBytes(32))).toThrow(/cannot be unwrapped/);
  });
});
