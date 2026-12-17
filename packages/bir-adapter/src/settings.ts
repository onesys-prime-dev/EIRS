/**
 * Where BIR is reached, and the rules about it (system-design §8.5): one address per environment,
 * https except to this machine, the fake BIR never on a production server, and a sandbox company
 * never to live. Shared by the sender (worker) and the settings screen's connection test (API).
 */
import { createPrivateKey } from 'node:crypto';
import type { BirClientConfig } from './client.js';
import { checkBaseUrl } from './client.js';
import { BirError } from './errors.js';
import { loadSigningKey } from './jws.js';

export type BirEnv = 'fake' | 'certification' | 'live';

export interface BirSettings {
  /** One address per environment. Only these are ever called (INF-6). */
  urls: Partial<Record<BirEnv, string>>;
  /** NTP server for the clock check; empty turns the check off. */
  ntpServer: string;
  /** On a production server the fake BIR is refused. */
  production: boolean;
}

export function birSettingsFromEnv(env: NodeJS.ProcessEnv = process.env): BirSettings {
  const urls: BirSettings['urls'] = {};
  if (env.BIR_BASE_URL) urls.fake = env.BIR_BASE_URL;
  if (env.BIR_CERT_URL) urls.certification = env.BIR_CERT_URL;
  if (env.BIR_LIVE_URL) urls.live = env.BIR_LIVE_URL;
  return {
    urls,
    ntpServer: env.BIR_NTP_SERVER ?? 'ph.pool.ntp.org',
    production: env.NODE_ENV === 'production',
  };
}

export interface CompanyForBir {
  id: string;
  eisCertNumber: string | null;
  birEnvironment: BirEnv;
  sandboxOf: string | null;
}

/** The address for an environment, or a config error saying what is wrong. */
export function birUrlFor(
  settings: BirSettings,
  environment: BirEnv,
  company: { sandboxOf: string | null },
): string {
  if (environment === 'fake' && settings.production) {
    throw new BirError('The fake BIR is not allowed on a production server', 'config');
  }
  if (environment === 'live' && company.sandboxOf) {
    throw new BirError('A sandbox company may never send to live BIR', 'config');
  }
  const url = settings.urls[environment];
  if (!url)
    throw new BirError(`No BIR address is set for the ${environment} environment`, 'config');
  checkBaseUrl(url);
  return url;
}

export interface CredentialForClient {
  applicationId: string;
  userId: string;
  appKey: string;
  password: string;
  signingPrivateKey: string;
  birPublicKey: string;
  eisKeyId: string;
}

export function birClientConfig(
  company: Pick<CompanyForBir, 'eisCertNumber'>,
  cred: CredentialForClient,
  baseUrl: string,
): BirClientConfig {
  if (!company.eisCertNumber) {
    throw new BirError('The company has no EIS certificate number yet', 'config');
  }
  let signingKey;
  try {
    signingKey = loadSigningKey(cred.signingPrivateKey);
  } catch {
    throw new BirError('The signing key in the BIR credential cannot be read', 'config');
  }
  return {
    baseUrl,
    accreditationId: company.eisCertNumber,
    applicationId: cred.applicationId,
    appKey: cred.appKey,
    userId: cred.userId,
    password: cred.password,
    birPublicKeyPem: cred.birPublicKey,
    eisKeyId: cred.eisKeyId,
    signingKey,
  };
}

/** A key that can sign documents: an RSA private key of at least 2048 bits. Throws a config error. */
export function checkSigningKeyPem(pem: string): void {
  try {
    const key = createPrivateKey(pem);
    const bits = key.asymmetricKeyDetails?.modulusLength ?? 0;
    if (key.asymmetricKeyType !== 'rsa' || bits < 2048) throw new Error('weak');
  } catch {
    throw new BirError(
      'The signing key must be an RSA private key of at least 2048 bits',
      'config',
    );
  }
}
