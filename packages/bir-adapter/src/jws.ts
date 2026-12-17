/** Compact JWS (RFC 7515), RS256 only: RSASSA-PKCS1-v1_5 with SHA-256, as BIR prescribes. */
import { createPrivateKey, sign, type KeyObject } from 'node:crypto';

export function loadSigningKey(pem: string): KeyObject {
  const key = createPrivateKey(pem);
  if (key.asymmetricKeyType !== 'rsa') throw new Error('The BIR signing key must be an RSA key');
  return key;
}

const b64u = (b: Buffer | string) => Buffer.from(b).toString('base64url');

/** Signs one e-document. `kid` is the EIS key ID BIR gave for this key pair. */
export function signDocument(payload: unknown, key: KeyObject, kid: string): string {
  const header = b64u(JSON.stringify({ alg: 'RS256', kid }));
  const body = b64u(JSON.stringify(payload));
  const signature = sign('sha256', Buffer.from(`${header}.${body}`), key);
  return `${header}.${body}.${b64u(signature)}`;
}
