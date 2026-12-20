/**
 * The BIR login a company's sender holds now. BIR signs its callbacks with the session key, so the
 * API needs the key to check one; the worker saves it at each login. The key is an encrypted field,
 * lives only as long as the login and is replaced by the next. Never log a result of these calls.
 */
import { decryptField, encryptField, type KeyRing } from '@eirs/crypto';
import { uuidv7 } from '@eirs/shared';
import type { BirEnvironment, PrismaClient } from './generated/client.js';

const TABLE = 'bir_sessions';
const COLUMN = 'session_key_enc';
/** An ended login is of no use; rows are removed once they are this old. */
const KEEP_AFTER_EXPIRY_MS = 24 * 3600_000;

export interface BirSessionInput {
  companyId: string;
  environment: BirEnvironment;
  /** The company's EIS Cert Number: BIR's `accreditationId` header. */
  accreditationId: string;
  applicationId: string;
  sessionKey: string;
  expiresAt: Date;
}

/** Saves the company's current login, replacing the one before it. */
export async function saveBirSession(
  db: PrismaClient,
  ring: KeyRing,
  input: BirSessionInput,
  now: Date = new Date(),
): Promise<void> {
  const existing = await db.birSession.findUnique({
    where: {
      companyId_environment: { companyId: input.companyId, environment: input.environment },
    },
    select: { id: true },
  });
  const id = existing?.id ?? uuidv7();
  const sessionKeyEnc = encryptField(ring, input.sessionKey, {
    companyId: input.companyId,
    table: TABLE,
    column: COLUMN,
    rowId: id,
  });
  const fields = {
    accreditationId: input.accreditationId,
    applicationId: input.applicationId,
    sessionKeyEnc,
    expiresAt: input.expiresAt,
  };
  await db.birSession.upsert({
    where: {
      companyId_environment: { companyId: input.companyId, environment: input.environment },
    },
    create: { id, companyId: input.companyId, environment: input.environment, ...fields },
    update: fields,
  });
  await db.birSession.deleteMany({
    where: { expiresAt: { lt: new Date(now.getTime() - KEEP_AFTER_EXPIRY_MS) } },
  });
}

export interface BirSessionKey {
  companyId: string;
  environment: BirEnvironment;
  sessionKey: string;
}

/**
 * The live logins that BIR's headers can mean. More than one is possible (the same IDs on two
 * companies), so the caller tries each key against the signature.
 */
export async function findBirSessionKeys(
  db: PrismaClient,
  ring: KeyRing,
  headers: { accreditationId: string; applicationId: string },
  now: Date = new Date(),
): Promise<BirSessionKey[]> {
  const rows = await db.birSession.findMany({
    where: {
      accreditationId: headers.accreditationId,
      applicationId: headers.applicationId,
      expiresAt: { gt: now },
    },
    // Latest login first (it ends latest). One company has one row per environment, so this is a safety cap only.
    orderBy: { expiresAt: 'desc' },
    take: 20,
  });
  const keys: BirSessionKey[] = [];
  for (const r of rows) {
    try {
      keys.push({
        companyId: r.companyId,
        environment: r.environment,
        sessionKey: decryptField(ring, r.sessionKeyEnc, {
          companyId: r.companyId,
          table: TABLE,
          column: COLUMN,
          rowId: r.id,
        }),
      });
    } catch {
      // A value that cannot be read (a key that was retired) is the same as no login.
    }
  }
  return keys;
}
