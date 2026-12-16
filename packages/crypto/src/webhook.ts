import { randomBytes } from 'node:crypto';
import { hmacSha256 } from './hashing.js';

/** A webhook's signing secret, shown to the user once. */
export function createWebhookSecret(): string {
  return `whsec_${randomBytes(32).toString('base64url')}`;
}

/**
 * The EIRS-Signature header (SEC-API-6). The receiver computes the same HMAC over
 * "<t>.<body>" and refuses a t older than five minutes.
 */
export function webhookSignature(secret: string, body: string, now = new Date()): string {
  const t = Math.floor(now.getTime() / 1000);
  return `t=${t},v1=${hmacSha256(Buffer.from(secret), `${t}.${body}`).toString('hex')}`;
}
