import { Inject, Injectable } from '@nestjs/common';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { z } from 'zod';
import { sha256 } from '@eirs/crypto';
import type { PrismaClient } from '@eirs/db';
import { AppError, uuidv7 } from '@eirs/shared';
import { CONFIG, MAILER, PRISMA, type AppConfig } from '../../config.js';
import { AuditService } from '../../common/audit.service.js';
import { auth } from '../../common/context.js';
import type { Mailer } from '../../common/mailer.js';

const B64 = z
  .string()
  .max(20_000)
  .regex(/^[A-Za-z0-9_-]+$/);

/** What the browser sends back after making a passkey. Extra fields are dropped, not stored. */
export const RegistrationBody = z.object({
  id: B64,
  rawId: B64,
  type: z.literal('public-key'),
  response: z.object({
    clientDataJSON: B64,
    attestationObject: B64,
    transports: z.array(z.string().max(20)).max(8).optional(),
  }),
  clientExtensionResults: z.record(z.string(), z.unknown()).default({}),
});

/** What the browser sends back after using a passkey. */
export const AssertionBody = z.object({
  id: B64,
  rawId: B64,
  type: z.literal('public-key'),
  response: z.object({
    clientDataJSON: B64,
    authenticatorData: B64,
    signature: B64,
    userHandle: B64.optional(),
  }),
  clientExtensionResults: z.record(z.string(), z.unknown()).default({}),
});

export type PasskeyPurpose = 'register' | 'login' | 'step_up';

const CHALLENGE_MS = 5 * 60_000;
const MAX_PASSKEYS = 10;
/** ES256, EdDSA, RS256: every common authenticator, and keys that fit the column. */
const ALGORITHMS = [-7, -8, -257];

/**
 * Passkeys (WebAuthn) as the second step, offered beside the authenticator app (SEC-AU-3; NIST
 * AAL2 wants a phishing-resistant option). The browser ties each answer to this site's address, so
 * a look-alike site cannot reuse it. A challenge lives on the session, works once and for one
 * purpose only.
 */
@Injectable()
export class PasskeysService {
  constructor(
    @Inject(PRISMA) private readonly db: PrismaClient,
    @Inject(CONFIG) private readonly cfg: AppConfig,
    @Inject(MAILER) private readonly mail: Mailer,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  private get rpId(): string {
    return new URL(this.cfg.appOrigin).hostname;
  }

  private async setChallenge(purpose: PasskeyPurpose, challenge: string): Promise<void> {
    await this.db.session.update({
      where: { idHash: auth().sessionHash },
      data: {
        webauthnChallenge: Buffer.from(challenge, 'base64url'),
        webauthnPurpose: purpose,
        webauthnAt: new Date(),
      },
    });
  }

  /** Takes the challenge off the session, so it cannot be answered twice. */
  private async takeChallenge(purpose: PasskeyPurpose): Promise<string> {
    const idHash = auth().sessionHash;
    const s = await this.db.session.findUniqueOrThrow({ where: { idHash } });
    const fresh = s.webauthnAt && Date.now() - s.webauthnAt.getTime() <= CHALLENGE_MS;
    if (!s.webauthnChallenge || s.webauthnPurpose !== purpose || !fresh) throw failed();
    const taken = await this.db.session.updateMany({
      where: { idHash, webauthnChallenge: s.webauthnChallenge },
      data: { webauthnChallenge: null, webauthnPurpose: null, webauthnAt: null },
    });
    if (taken.count !== 1) throw failed();
    return Buffer.from(s.webauthnChallenge).toString('base64url');
  }

  async list() {
    const rows = await this.db.webauthnCredential.findMany({
      where: { userId: auth().user.id },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      createdAt: r.createdAt,
      lastUsedAt: r.lastUsedAt,
    }));
  }

  async registrationOptions() {
    const a = auth();
    const existing = await this.db.webauthnCredential.findMany({ where: { userId: a.user.id } });
    if (existing.length >= MAX_PASSKEYS) {
      throw new AppError('CONFLICT', undefined, `At most ${String(MAX_PASSKEYS)} passkeys.`);
    }
    const options = await generateRegistrationOptions({
      rpName: 'EIRS',
      rpID: this.rpId,
      userID: Buffer.from(a.user.id),
      userName: a.user.email,
      userDisplayName: a.user.name,
      attestationType: 'none',
      supportedAlgorithmIDs: ALGORITHMS,
      excludeCredentials: existing.map(descriptor),
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
    });
    await this.setChallenge('register', options.challenge);
    return options;
  }

  async register(response: RegistrationResponseJSON, name: string): Promise<void> {
    const a = auth();
    const expectedChallenge = await this.takeChallenge('register');
    const info = await verifyRegistrationResponse({
      response,
      expectedChallenge,
      expectedOrigin: this.cfg.appOrigin,
      expectedRPID: this.rpId,
      requireUserVerification: true,
      supportedAlgorithmIDs: ALGORITHMS,
    }).then(
      (r) => (r.verified ? r.registrationInfo : undefined),
      () => undefined,
    );
    if (!info) throw failed();

    const credentialId = Buffer.from(info.credential.id, 'base64url');
    const credentialIdHash = sha256(info.credential.id);
    if (await this.db.webauthnCredential.findUnique({ where: { credentialIdHash } })) {
      throw new AppError('CONFLICT', undefined, 'This passkey is already set up.');
    }
    const id = uuidv7();
    await this.db.$transaction(async (tx) => {
      await tx.webauthnCredential.create({
        data: {
          id,
          userId: a.user.id,
          credentialIdHash,
          credentialId,
          publicKey: Buffer.from(info.credential.publicKey),
          signCount: BigInt(info.credential.counter),
          transports: info.credential.transports?.join(',').slice(0, 100) || null,
          name,
        },
      });
      await this.audit.record(tx, {
        companyId: null,
        module: 'auth',
        action: 'auth.passkey_added',
        entityType: 'user',
        entityId: a.user.id,
        after: { passkeyId: id, name },
      });
    });
    await this.mail.send(
      a.user.email,
      'EIRS: a passkey was added',
      'A passkey was added to your EIRS account. If this was not you, tell your administrator at once.',
    );
  }

  async remove(id: string): Promise<void> {
    const a = auth();
    await this.db.$transaction(async (tx) => {
      const r = await tx.webauthnCredential.deleteMany({ where: { id, userId: a.user.id } });
      if (r.count !== 1) throw new AppError('NOT_FOUND');
      await this.audit.record(tx, {
        companyId: null,
        module: 'auth',
        action: 'auth.passkey_removed',
        entityType: 'user',
        entityId: a.user.id,
        after: { passkeyId: id },
      });
    });
    await this.mail.send(
      a.user.email,
      'EIRS: a passkey was removed',
      'A passkey was removed from your EIRS account. If this was not you, tell your administrator at once.',
    );
  }

  async assertionOptions(purpose: 'login' | 'step_up') {
    const rows = await this.db.webauthnCredential.findMany({ where: { userId: auth().user.id } });
    if (rows.length === 0) {
      throw new AppError('CONFLICT', undefined, 'No passkey is set up for this account.');
    }
    const options = await generateAuthenticationOptions({
      rpID: this.rpId,
      allowCredentials: rows.map(descriptor),
      userVerification: 'required',
    });
    await this.setChallenge(purpose, options.challenge);
    return options;
  }

  /** True only for a fresh answer, for this purpose, from one of this user's own passkeys. */
  async verify(response: AuthenticationResponseJSON, purpose: 'login' | 'step_up') {
    const expectedChallenge = await this.takeChallenge(purpose);
    const row = await this.db.webauthnCredential.findUnique({
      where: { credentialIdHash: sha256(response.id) },
    });
    if (!row || row.userId !== auth().user.id) return false;
    const result = await verifyAuthenticationResponse({
      response,
      expectedChallenge,
      expectedOrigin: this.cfg.appOrigin,
      expectedRPID: this.rpId,
      requireUserVerification: true,
      credential: {
        id: response.id,
        publicKey: new Uint8Array(row.publicKey),
        counter: Number(row.signCount),
      },
    }).then(
      (r) => (r.verified ? r.authenticationInfo : undefined),
      () => undefined,
    );
    if (!result) return false;
    await this.db.webauthnCredential.update({
      where: { id: row.id },
      data: { signCount: BigInt(result.newCounter), lastUsedAt: new Date() },
    });
    return true;
  }
}

function descriptor(r: { credentialId: Uint8Array; transports: string | null }) {
  return {
    id: Buffer.from(r.credentialId).toString('base64url'),
    ...(r.transports ? { transports: r.transports.split(',') as AuthenticatorTransport[] } : {}),
  };
}

function failed(): AppError {
  return new AppError('AUTH_MFA_INVALID', undefined, 'The passkey was not accepted. Try again.');
}
