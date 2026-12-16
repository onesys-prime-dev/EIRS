/** The next serial number of a branch's series, taken inside the issuing transaction. */
import type { DocType, TenantClient } from '@eirs/db';
import { AppError } from '@eirs/shared';
import type { Actor } from './drafts.service.js';

export function formatSerial(prefix: string, n: bigint, padding: number): string {
  return `${prefix}${n.toString().padStart(padding, '0')}`;
}

type Tx = Pick<TenantClient, '$queryRaw' | 'documentSeries'>;

export interface LockedSeries {
  number: bigint;
  serialNo: string;
  seriesFrom: string;
  seriesTo: string | null;
  /** Moves the counter on. Call once the document is written. */
  use(now: Date): Promise<unknown>;
}

/**
 * Locks the active series until the transaction ends, so numbers have no gaps and no duplicates.
 * Call `use()` after the document is written; a rollback leaves the number unused.
 */
export async function lockSeries(
  tx: Tx,
  actor: Actor,
  branchId: string,
  docType: DocType,
): Promise<LockedSeries> {
  type Row = {
    id: string;
    prefix: string;
    padding: number;
    start_number: bigint;
    next_number: bigint;
    end_number: bigint | null;
    first_used_at: Date | null;
  };
  const [series] = await tx.$queryRaw<Row[]>`
    SELECT id, prefix, padding, start_number, next_number, end_number, first_used_at
    FROM document_series
    WHERE company_id = ${actor.companyId} AND branch_id = ${branchId}
      AND doc_type = ${docType} AND status = 'active'
    FOR UPDATE`;
  if (!series) {
    const kind = docType === 'INVOICE' ? 'invoice' : 'credit memo';
    throw new AppError(
      'SERIES_NOT_SET',
      undefined,
      `Set up an active ${kind} number series for this branch first.`,
    );
  }
  const number = BigInt(series.next_number);
  if (series.end_number !== null && number > BigInt(series.end_number)) {
    throw new AppError('SERIES_EXHAUSTED');
  }
  const format = (n: bigint) => formatSerial(series.prefix, n, Number(series.padding));
  return {
    number,
    serialNo: format(number),
    seriesFrom: format(BigInt(series.start_number)),
    seriesTo: series.end_number === null ? null : format(BigInt(series.end_number)),
    use: (now: Date) =>
      tx.documentSeries.update({
        where: { id: series.id },
        data: {
          nextNumber: number + 1n,
          firstUsedAt: series.first_used_at ?? now,
          updatedBy: actor.userId,
        },
      }),
  };
}
