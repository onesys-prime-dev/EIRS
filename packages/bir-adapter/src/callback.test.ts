import { describe, expect, it } from 'vitest';
import { CALLBACK_PATHS, verifyCallback, type CallbackRequest } from './callback.js';
import { aesEncrypt, hmacHeader, phDatetime } from './protocol.js';

const KEY = 'k'.repeat(32);
const PATH = CALLBACK_PATHS[0]!;
const NOW = new Date('2026-12-20T04:00:00Z');

function signed(over: Partial<CallbackRequest> & { key?: string; payload?: unknown } = {}) {
  const datetime = over.datetime ?? phDatetime(NOW);
  const key = over.key ?? KEY;
  const payload = over.payload ?? { submitId: 'ACC-20261220-abc123', processStatusCode: '01' };
  return {
    method: 'PUT',
    path: PATH,
    datetime,
    authorization: hmacHeader(key, datetime, 'PUT', over.path ?? PATH),
    body: { data: aesEncrypt(key, JSON.stringify(payload)) },
    ...over,
  } satisfies CallbackRequest;
}

describe('verifyCallback', () => {
  it('accepts a call signed with the session key and returns the submit ID', () => {
    expect(verifyCallback(KEY, signed(), NOW)).toEqual({
      ok: true,
      submitId: 'ACC-20261220-abc123',
    });
  });

  it('accepts the path without a version', () => {
    const p = CALLBACK_PATHS[1]!;
    expect(verifyCallback(KEY, signed({ path: p }), NOW).ok).toBe(true);
  });

  it('refuses another key, a changed path and a changed time', () => {
    expect(verifyCallback('z'.repeat(32), signed(), NOW)).toEqual({
      ok: false,
      reason: 'signature',
    });
    expect(verifyCallback(KEY, { ...signed(), path: '/api/v1/other' }, NOW).ok).toBe(false);
    const s = signed();
    expect(
      verifyCallback(KEY, { ...s, datetime: phDatetime(new Date(NOW.getTime() - 1000)) }, NOW).ok,
    ).toBe(false);
  });

  it('refuses a time more than ten minutes from now, either way', () => {
    const old = phDatetime(new Date(NOW.getTime() - 11 * 60_000));
    const ahead = phDatetime(new Date(NOW.getTime() + 11 * 60_000));
    expect(verifyCallback(KEY, signed({ datetime: old }), NOW)).toEqual({
      ok: false,
      reason: 'time',
    });
    expect(verifyCallback(KEY, signed({ datetime: ahead }), NOW)).toEqual({
      ok: false,
      reason: 'time',
    });
    expect(
      verifyCallback(
        KEY,
        signed({ datetime: phDatetime(new Date(NOW.getTime() - 9 * 60_000)) }),
        NOW,
      ).ok,
    ).toBe(true);
  });

  it('refuses missing or malformed headers without throwing', () => {
    expect(verifyCallback(KEY, { ...signed(), datetime: undefined }, NOW).ok).toBe(false);
    expect(verifyCallback(KEY, { ...signed(), datetime: 'not a time' }, NOW).ok).toBe(false);
    expect(verifyCallback(KEY, { ...signed(), authorization: undefined }, NOW).ok).toBe(false);
    expect(verifyCallback(KEY, { ...signed(), authorization: '' }, NOW).ok).toBe(false);
    expect(verifyCallback('short', signed(), NOW).ok).toBe(false);
  });

  it('refuses a body that is not what BIR sends', () => {
    for (const body of [null, [], {}, { data: 1 }, { data: '' }, { data: 'not base64 aes' }]) {
      expect(verifyCallback(KEY, signed({ body }), NOW)).toEqual({ ok: false, reason: 'body' });
    }
    // Encrypted under another key: the signature is fine, the content is not for us.
    const other = { data: aesEncrypt('o'.repeat(32), JSON.stringify({ submitId: 'ABC-1' })) };
    expect(verifyCallback(KEY, signed({ body: other }), NOW)).toEqual({
      ok: false,
      reason: 'body',
    });
  });

  it('refuses a submit ID that is not one (path tricks, spaces, too long)', () => {
    for (const submitId of ['../x', 'a b', 'a'.repeat(65), '', 7, null]) {
      expect(verifyCallback(KEY, signed({ payload: { submitId } }), NOW).ok).toBe(false);
    }
  });
});
