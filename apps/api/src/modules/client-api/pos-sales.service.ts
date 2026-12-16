/**
 * Sales and memos that arrive from outside: the client API and uploaded files. The same draft,
 * tax engine and issue transaction as the screens, with one rule on top: one reference, one
 * document (SEC-API-3).
 */
import { Inject, Injectable } from '@nestjs/common';
import { contentHash } from '@eirs/crypto';
import type { TenantClient } from '@eirs/db';
import { AppError, manilaDate } from '@eirs/shared';
import { CONFIG, type AppConfig } from '../../config.js';
import { DraftsService, type Actor } from '../invoices/drafts.service.js';
import { InvoiceService } from '../invoices/invoice.service.js';
import { MemoService } from '../memos/memo.service.js';
import type { ApiMemo, Sale } from './schema.js';

/** A POS clock may run a little ahead of the server's. */
const CLOCK_SLACK_MS = 5 * 60_000;

const duplicate = (field: string) => new AppError('DUPLICATE_REFERENCE_CONFLICT', field);

export interface Issued {
  id: string;
  /** True when this reference had already been issued, with the same content. */
  repeated: boolean;
}

@Injectable()
export class PosSalesService {
  constructor(
    @Inject(DraftsService) private readonly drafts: DraftsService,
    @Inject(InvoiceService) private readonly invoices: InvoiceService,
    @Inject(MemoService) private readonly memos: MemoService,
    @Inject(CONFIG) private readonly cfg: AppConfig,
  ) {}

  async issue(
    db: TenantClient,
    actor: Actor & { branchLimit: string },
    /** A file may leave the totals out. */
    sale: Omit<Sale, 'expectedTotals'> & { expectedTotals: Partial<Sale['expectedTotals']> },
    channel: { source: 'api' | 'upload'; apiClientId: string | null },
  ): Promise<Issued> {
    const hash = contentHash(sale);
    const earlier = async (): Promise<Issued | null> => {
      const found = await db.invoice.findFirst({
        where: { posReference: sale.posReference },
        select: { id: true, branchId: true, requestHash: true },
      });
      if (!found) return null;
      if (
        found.branchId !== actor.branchLimit ||
        !found.requestHash ||
        !Buffer.from(found.requestHash).equals(hash)
      ) {
        throw duplicate('posReference');
      }
      return { id: found.id, repeated: true };
    };
    const already = await earlier();
    if (already) return already;

    const soldAt = this.soldAt(sale.soldAt);
    const lines = await this.products(db, sale.lines);
    const draftId = await this.drafts.save(
      db,
      actor,
      {
        branchId: actor.branchLimit,
        buyerName: sale.customer?.name,
        buyerAddress: sale.customer?.address,
        buyerTin: sale.customer?.tin,
        notes: sale.notes,
        lines,
        claims: sale.discountClaims,
      },
      undefined,
      manilaDate(soldAt),
    );
    try {
      const id = await this.invoices.issue(db, actor, draftId, {
        sale: {
          ...channel,
          posReference: sale.posReference,
          requestHash: hash,
          soldAt,
          expected: sale.expectedTotals,
        },
      });
      return { id, repeated: false };
    } catch (e) {
      await this.drafts.discard(db, actor, draftId);
      // Two copies of one request at once: the other one may have issued it just now.
      const winner = await earlier();
      if (winner) return winner;
      throw e;
    }
  }

  async creditMemo(
    db: TenantClient,
    actor: Actor,
    invoiceId: string,
    body: ApiMemo,
  ): Promise<Issued> {
    const { posReference, ...input } = body;
    const hash = contentHash({ invoiceId, ...body });
    const earlier = async (): Promise<Issued | null> => {
      const found = await db.memo.findFirst({
        where: { posReference },
        select: { id: true, requestHash: true },
      });
      if (!found) return null;
      if (!found.requestHash || !Buffer.from(found.requestHash).equals(hash)) {
        throw duplicate('posReference');
      }
      return { id: found.id, repeated: true };
    };
    const already = await earlier();
    if (already) return already;
    try {
      const id = await this.memos.issue(db, actor, invoiceId, input, {
        posReference,
        requestHash: hash,
      });
      return { id, repeated: false };
    } catch (e) {
      // The loser of two copies can fail on the reference, or on there being nothing left.
      const winner = await earlier();
      if (winner) return winner;
      throw e;
    }
  }

  /** An invoice is for a sale just made; late ones go through the Replacements screen. */
  private soldAt(value: string | undefined): Date {
    const now = Date.now();
    const at = value ? new Date(value) : new Date(now);
    if (at.getTime() > now + CLOCK_SLACK_MS) {
      throw new AppError('VALIDATION_FAILED', 'soldAt', 'The sale cannot be in the future.');
    }
    // Counted in calendar days: a file often gives only the date of a sale.
    if (manilaDate(at) < manilaDate(new Date(now - this.cfg.posSaleMaxAgeDays * 86_400_000))) {
      throw new AppError(
        'VALIDATION_FAILED',
        'soldAt',
        `The sale is more than ${this.cfg.posSaleMaxAgeDays} days old. ` +
          'If a manual invoice was issued, enter it under Replacements.',
      );
    }
    return at.getTime() > now ? new Date(now) : at;
  }

  /** Product codes to IDs. Unknown codes are refused, never created. */
  private async products(db: TenantClient, lines: Sale['lines']) {
    const found = await db.product.findMany({
      where: { code: { in: lines.map((l) => l.productCode) }, status: 'active' },
      select: { id: true, code: true },
    });
    const byCode = new Map(found.map((p) => [p.code.toLowerCase(), p.id]));
    return lines.map(({ productCode, ...line }, i) => {
      const productId = byCode.get(productCode.toLowerCase());
      if (!productId) {
        throw new AppError(
          'UNKNOWN_PRODUCT',
          `lines.${i}.productCode`,
          `There is no active product with the code ${productCode}.`,
        );
      }
      return { productId, ...line };
    });
  }
}
