/**
 * Checking a result callback from BIR (API Guide v2.3 §7.4). BIR calls our server with an HTTP PUT
 * to `/api/{version}/receive_invoice_result` when a batch is done. The path is confirmed; the
 * security scheme is not (docs/fake-bir-assumptions.md A-8): it is taken to be signed like our own
 * requests, an HMAC with the session key over the time, method and path, with the body encrypted
 * under the same key.
 *
 * That scheme does not cover the body, so a callback is only a hint (threat model S-6): what it
 * proves is that someone with the session key (BIR) made a call a moment ago. The caller uses it to
 * ask BIR for the result now, and never settles a document from what it says.
 */
import { timingSafeEqual } from 'node:crypto';
import { CLOCK_WINDOW_MS, aesDecrypt, hmacHeader, parsePhDatetime } from './protocol.js';

/** Where BIR calls, with and without the version in the path. */
export const CALLBACK_PATHS = ['/api/v1/receive_invoice_result', '/api/receive_invoice_result'];

export interface CallbackRequest {
  method: string;
  /** The path BIR called, as BIR wrote it (the signature covers it). */
  path: string;
  /** The `datetime` header: yyyyMMddHHmmss, Philippine time. */
  datetime: string | undefined;
  /** The `authorization` header: "Bearer " and the HMAC in base64. */
  authorization: string | undefined;
  /** The parsed JSON body: `{ "data": <AES base64> }`. */
  body: unknown;
}

export type CallbackCheck =
  { ok: true; submitId: string } | { ok: false; reason: 'time' | 'signature' | 'body' };

const SUBMIT_ID = /^[0-9A-Za-z-]{1,64}$/;
const MAX_DATA_CHARS = 64 * 1024;

/** Checks one candidate session key against a callback. Never throws. */
export function verifyCallback(sessionKey: string, req: CallbackRequest, now: Date): CallbackCheck {
  const sent = typeof req.datetime === 'string' ? parsePhDatetime(req.datetime) : null;
  if (!sent || Math.abs(now.getTime() - sent.getTime()) > CLOCK_WINDOW_MS) {
    return { ok: false, reason: 'time' };
  }
  if (typeof req.authorization !== 'string' || typeof req.datetime !== 'string') {
    return { ok: false, reason: 'signature' };
  }
  let expected: Buffer;
  try {
    expected = Buffer.from(hmacHeader(sessionKey, req.datetime, req.method, req.path), 'utf8');
  } catch {
    return { ok: false, reason: 'signature' }; // a session key of the wrong length
  }
  const got = Buffer.from(req.authorization, 'utf8');
  if (got.length !== expected.length || !timingSafeEqual(got, expected)) {
    return { ok: false, reason: 'signature' };
  }
  const data = (req.body as { data?: unknown } | null)?.data;
  if (typeof data !== 'string' || data.length === 0 || data.length > MAX_DATA_CHARS) {
    return { ok: false, reason: 'body' };
  }
  try {
    const p = JSON.parse(aesDecrypt(sessionKey, data)) as { submitId?: unknown } | null;
    if (typeof p?.submitId === 'string' && SUBMIT_ID.test(p.submitId)) {
      return { ok: true, submitId: p.submitId };
    }
  } catch {
    // fall through
  }
  return { ok: false, reason: 'body' };
}
