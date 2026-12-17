/**
 * A company's BIR keys and password (security-baseline KM-3). Written through the BIR settings
 * screen, read only by the worker's sender and the connection test. The secrets are encrypted
 * fields: the key ring is in the server's settings, never in the database.
 */
import { decryptField, encryptField, type KeyRing } from '@eirs/crypto';
import { uuidv7 } from '@eirs/shared';
import type { BirCredential, BirEnvironment, Prisma } from './generated/client.js';

const TABLE = 'bir_credentials';

export interface BirCredentialInput {
  environment: BirEnvironment;
  applicationId: string;
  userId: string;
  appKey: string;
  password: string;
  /** PEM of the taxpayer's RSA key used to sign each document. */
  signingPrivateKey: string;
  /** PEM of BIR's public key for the login data. */
  birPublicKey: string;
  eisKeyId: string;
  validFrom?: Date | null;
  validTo?: Date | null;
}

export interface BirCredentialSecrets {
  id: string;
  version: number;
  environment: BirEnvironment;
  applicationId: string;
  userId: string;
  appKey: string;
  password: string;
  signingPrivateKey: string;
  birPublicKey: string;
  eisKeyId: string;
  validTo: Date | null;
}

/** The calls made here, so the plain client and the company-filtered one both fit. */
export interface BirCredentialWriteDb {
  birCredential: {
    findFirst(args: {
      where: Prisma.BirCredentialWhereInput;
      orderBy: { version: 'desc' };
      select: { version: true };
    }): PromiseLike<{ version: number } | null>;
    updateMany(args: {
      where: Prisma.BirCredentialWhereInput;
      data: { status: 'revoked' };
    }): PromiseLike<unknown>;
    create(args: { data: Prisma.BirCredentialUncheckedCreateInput }): PromiseLike<unknown>;
  };
}
export interface BirCredentialReadDb {
  birCredential: {
    findFirst(args: {
      where: Prisma.BirCredentialWhereInput;
      orderBy: { version: 'desc' };
    }): PromiseLike<BirCredential | null>;
  };
}

/** Saves a new version and revokes the old one. Call inside a transaction. */
export async function saveBirCredential(
  tx: BirCredentialWriteDb,
  ring: KeyRing,
  companyId: string,
  input: BirCredentialInput,
  createdBy: string | null,
): Promise<{ id: string; version: number }> {
  const latest = await tx.birCredential.findFirst({
    where: { companyId, environment: input.environment },
    orderBy: { version: 'desc' },
    select: { version: true },
  });
  const id = uuidv7();
  const enc = (column: string, value: string) =>
    encryptField(ring, value, { companyId, table: TABLE, column, rowId: id });
  await tx.birCredential.updateMany({
    where: { companyId, environment: input.environment, status: 'active' },
    data: { status: 'revoked' },
  });
  const version = (latest?.version ?? 0) + 1;
  await tx.birCredential.create({
    data: {
      id,
      companyId,
      environment: input.environment,
      version,
      applicationId: input.applicationId,
      userId: input.userId,
      appKeyEnc: enc('app_key_enc', input.appKey),
      passwordEnc: enc('password_enc', input.password),
      signingKeyEnc: enc('signing_key_enc', input.signingPrivateKey),
      birPublicKey: input.birPublicKey,
      eisKeyId: input.eisKeyId,
      validFrom: input.validFrom ?? null,
      validTo: input.validTo ?? null,
      createdBy,
    },
  });
  return { id, version };
}

/** The active credential with its secrets decrypted, for the sender. Never log the result. */
export async function loadBirCredential(
  db: BirCredentialReadDb,
  ring: KeyRing,
  companyId: string,
  environment: BirEnvironment,
): Promise<BirCredentialSecrets | null> {
  const row = await db.birCredential.findFirst({
    where: { companyId, environment, status: 'active' },
    orderBy: { version: 'desc' },
  });
  if (!row) return null;
  const dec = (column: string, value: Uint8Array) =>
    decryptField(ring, value, { companyId, table: TABLE, column, rowId: row.id });
  return {
    id: row.id,
    version: row.version,
    environment: row.environment,
    applicationId: row.applicationId,
    userId: row.userId,
    appKey: dec('app_key_enc', row.appKeyEnc),
    password: dec('password_enc', row.passwordEnc),
    signingPrivateKey: dec('signing_key_enc', row.signingKeyEnc),
    birPublicKey: row.birPublicKey,
    eisKeyId: row.eisKeyId,
    validTo: row.validTo,
  };
}
