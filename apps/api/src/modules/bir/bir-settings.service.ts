/** The two BIR changes that can be held for a second approval (see ApprovalsService). */
import { Inject, Injectable } from '@nestjs/common';
import { createPublicKey } from 'node:crypto';
import { z } from 'zod';
import { BirError, checkSigningKeyPem } from '@eirs/bir-adapter';
import { saveBirCredential } from '@eirs/db';
import { AppError } from '@eirs/shared';
import { AuditService } from '../../common/audit.service.js';
import { companyId } from '../../common/context.js';
import { TenantDb } from '../../common/tenant-db.js';
import { CONFIG, type AppConfig } from '../../config.js';

const WAITING = ['pending', 'sending', 'received', 'retrying', 'failed_needs_action'] as const;

export const Env = z.enum(['fake', 'certification', 'live']);
export const text = (max: number) => z.string().trim().min(1).max(max);
export const isoDate = z.iso.date();

export const CredentialBody = z
  .object({
    environment: Env,
    applicationId: text(100),
    userId: text(100),
    appKey: text(300),
    password: text(300),
    /** PEM, written once; never shown again. */
    signingPrivateKey: text(8000),
    /** BIR's public key (PEM). */
    birPublicKey: text(3000),
    eisKeyId: text(100),
    validFrom: isoDate.nullable().optional(),
    validTo: isoDate.nullable().optional(),
  })
  .strict();

export const EnvironmentBody = z.object({ environment: Env }).strict();
export type CredentialInput = z.infer<typeof CredentialBody>;
export type EnvironmentInput = z.infer<typeof EnvironmentBody>;

function createPublicKeyOrThrow(pem: string): void {
  try {
    createPublicKey(pem);
  } catch {
    throw new BirError('BIR public key could not be read', 'config');
  }
}

@Injectable()
export class BirSettingsService {
  constructor(
    @Inject(TenantDb) private readonly tdb: TenantDb,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(CONFIG) private readonly cfg: AppConfig,
  ) {}

  /** Checks that the keys can be read, before anything is saved or held. */
  check(b: CredentialInput): void {
    if (b.environment === 'fake' && this.cfg.production) {
      throw new AppError('VALIDATION_FAILED', 'environment', 'The fake BIR is not allowed here.');
    }
    try {
      checkSigningKeyPem(b.signingPrivateKey);
      createPublicKeyOrThrow(b.birPublicKey);
    } catch (e) {
      throw new AppError(
        'VALIDATION_FAILED',
        'signingPrivateKey',
        e instanceof BirError ? e.message : 'A key could not be read.',
      );
    }
  }

  async saveCredentials(b: CredentialInput, userId: string) {
    this.check(b);
    const db = this.tdb.get();
    const saved = await db.$transaction(async (tx) => {
      const r = await saveBirCredential(
        tx,
        this.cfg.fieldKeys,
        companyId(),
        {
          environment: b.environment,
          applicationId: b.applicationId,
          userId: b.userId,
          appKey: b.appKey,
          password: b.password,
          signingPrivateKey: b.signingPrivateKey,
          birPublicKey: b.birPublicKey,
          eisKeyId: b.eisKeyId,
          validFrom: b.validFrom ? new Date(b.validFrom) : null,
          validTo: b.validTo ? new Date(b.validTo) : null,
        },
        userId,
      );
      // No secret in the audit record: which environment, which version, which key ID.
      await this.audit.record(tx, {
        companyId: companyId(),
        module: 'bir',
        action: 'bir.credentials_saved',
        entityType: 'bir_credential',
        entityId: r.id,
        after: {
          environment: b.environment,
          version: r.version,
          applicationId: b.applicationId,
          eisKeyId: b.eisKeyId,
        },
      });
      return r;
    });
    return { environment: b.environment, version: saved.version };
  }

  async switchEnvironment(b: EnvironmentInput, userId: string) {
    const db = this.tdb.get();
    return db.$transaction(async (tx) => {
      const company = await tx.company.findUniqueOrThrow({ where: { id: companyId() } });
      if (company.birEnvironment === b.environment) return { environment: b.environment };
      if (b.environment === 'fake' && this.cfg.production) {
        throw new AppError('VALIDATION_FAILED', 'environment', 'The fake BIR is not allowed here.');
      }
      if (b.environment === 'live' && company.sandboxOf) {
        throw new AppError(
          'VALIDATION_FAILED',
          'environment',
          'A sandbox company can never send to live BIR.',
        );
      }
      if (b.environment !== 'fake' && !company.eisCertNumber) {
        throw new AppError(
          'VALIDATION_FAILED',
          'environment',
          'Enter the EIS certificate number in the company settings first.',
        );
      }
      const cred = await tx.birCredential.count({
        where: { environment: b.environment, status: 'active' },
      });
      if (cred === 0) {
        throw new AppError(
          'VALIDATION_FAILED',
          'environment',
          `Save the ${b.environment} BIR credentials first.`,
        );
      }
      // Documents made for one environment must not leave for another.
      const waiting = await tx.eisDocument.count({ where: { status: { in: [...WAITING] } } });
      if (waiting > 0) {
        throw new AppError(
          'CONFLICT',
          undefined,
          'Some documents are still waiting for BIR or need action. Finish them before switching.',
        );
      }
      await tx.company.update({
        where: { id: companyId() },
        data: { birEnvironment: b.environment, updatedBy: userId },
      });
      await this.audit.record(tx, {
        companyId: companyId(),
        module: 'bir',
        action: 'bir.environment_changed',
        entityType: 'company',
        entityId: companyId(),
        before: { environment: company.birEnvironment },
        after: { environment: b.environment },
      });
      return { environment: b.environment };
    });
  }
}
