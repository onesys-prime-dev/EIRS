/**
 * BIR's result callback (decision C15, optional; docs/fake-bir-assumptions.md A-8). When a batch is
 * done BIR calls us with the submit ID. What this does with the call is deliberately small:
 *
 *   - it checks the signature with the session key of the company's current BIR login;
 *   - it brings forward the time the worker next asks BIR about that batch to "now".
 *
 * It never settles a document from the callback. BIR's signature does not cover the body, so the
 * body could be swapped in transit, and a result on a tax document must come from BIR's own answer
 * to our own question (threat model S-6). Worst case of a forged or replayed callback: one extra
 * question to BIR, which the worker's pacing already limits. Every refusal looks the same, so the
 * answer tells a caller nothing about which part was wrong.
 */
import { Inject, Injectable } from '@nestjs/common';
import { verifyCallback } from '@eirs/bir-adapter';
import { findBirSessionKeys, type PrismaClient } from '@eirs/db';
import { AppError } from '@eirs/shared';
import { logger } from '../../common/logger.js';
import { RateLimiter } from '../../common/rate-limit.js';
import { CONFIG, PRISMA, type AppConfig } from '../../config.js';

export interface CallbackCall {
  ip: string | undefined;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: unknown;
}

const HEADER_MAX = 100;

function one(v: string | string[] | undefined): string | undefined {
  return typeof v === 'string' && v.length > 0 && v.length <= HEADER_MAX ? v : undefined;
}

@Injectable()
export class BirCallbackService {
  /** BIR calls from a few addresses, once per finished batch. */
  private readonly perAddress = new RateLimiter(300, 60_000);

  constructor(
    @Inject(PRISMA) private readonly db: PrismaClient,
    @Inject(CONFIG) private readonly cfg: AppConfig,
  ) {}

  async receive(call: CallbackCall): Promise<{ status: 'received' }> {
    // Off unless the installer or operator turned it on: nothing is exposed otherwise.
    if (!this.cfg.birCallback) throw new AppError('NOT_FOUND');
    this.perAddress.hit(call.ip ?? 'unknown');

    const accreditationId = one(call.headers.accreditationid);
    const applicationId = one(call.headers.applicationid);
    const datetime = one(call.headers.datetime);
    const authorization =
      typeof call.headers.authorization === 'string' && call.headers.authorization.length <= 200
        ? call.headers.authorization
        : undefined;
    const at = new Date();

    const reasons: string[] = [];
    if (accreditationId && applicationId) {
      const keys = await findBirSessionKeys(
        this.db,
        this.cfg.fieldKeys,
        { accreditationId, applicationId },
        at,
      );
      for (const k of keys) {
        const check = verifyCallback(
          k.sessionKey,
          { method: 'PUT', path: call.path, datetime, authorization, body: call.body },
          at,
        );
        if (!check.ok) {
          reasons.push(check.reason);
          continue;
        }
        const moved = await this.db.transmissionBatch.updateMany({
          where: { companyId: k.companyId, submitId: check.submitId, status: 'submitted' },
          data: { nextInquiryAt: at },
        });
        logger.info(
          {
            event: 'bir_callback',
            companyId: k.companyId,
            submitId: check.submitId,
            batches: moved.count,
          },
          'BIR callback accepted',
        );
        return { status: 'received' };
      }
    }
    logger.warn(
      {
        event: 'bir_callback_refused',
        ip: call.ip,
        reasons: reasons.length ? reasons : ['unknown_sender'],
      },
      'security',
    );
    throw new AppError('CALLBACK_REFUSED');
  }
}
