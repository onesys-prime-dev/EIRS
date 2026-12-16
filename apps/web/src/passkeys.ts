import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser';
import { ApiError, post } from './api';

/** False in old browsers and on addresses that are not secure: the code from the app still works. */
export const passkeysSupported = (): boolean => browserSupportsWebAuthn();

/** The browser's own prompt can be cancelled or time out; say that in plain words. */
async function prompt<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch {
    throw new ApiError(0, 'AUTH_MFA_INVALID', 'The passkey was not used. Try again.');
  }
}

/** Second step at sign-in. */
export async function signInWithPasskey(): Promise<void> {
  const optionsJSON = await post<PublicKeyCredentialRequestOptionsJSON>(
    '/api/auth/passkey/options',
  );
  const response = await prompt(() => startAuthentication({ optionsJSON }));
  await post('/api/auth/passkey', { response });
}

export async function stepUpWithPasskey(password: string): Promise<void> {
  const optionsJSON = await post<PublicKeyCredentialRequestOptionsJSON>(
    '/api/auth/step-up/passkey/options',
  );
  const response = await prompt(() => startAuthentication({ optionsJSON }));
  await post('/api/auth/step-up/passkey', { password, response });
}

/** Needs a recent step-up; the server refuses otherwise. */
export async function addPasskey(name: string): Promise<void> {
  const optionsJSON = await post<PublicKeyCredentialCreationOptionsJSON>(
    '/api/me/passkeys/options',
  );
  const response = await prompt(() => startRegistration({ optionsJSON }));
  await post('/api/me/passkeys', { name, response });
}
