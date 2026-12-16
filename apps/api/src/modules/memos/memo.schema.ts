import { z } from 'zod';
import { moneyPattern, pricePattern } from '@eirs/shared';

export const MEMO_REASONS = {
  RETURN: 'Goods returned',
  PRICE_ADJUSTMENT: 'Price adjustment',
  ERROR: 'Error on the invoice',
} as const;

const lineNo = z.number().int().min(1).max(1000);

/** A returned quantity, or an amount off the line. */
const MemoLine = z.union([
  z.object({ lineNo, qty: z.string().regex(pricePattern, 'Up to 4 decimals') }).strict(),
  z.object({ lineNo, amount: z.string().regex(moneyPattern, 'Up to 2 decimals') }).strict(),
]);

const Lines = z
  .array(MemoLine)
  .min(1)
  .max(1000)
  .refine((l) => new Set(l.map((x) => x.lineNo)).size === l.length, 'A line is listed twice');

export const MemoPreviewBody = z.object({ lines: Lines }).strict();

export const MemoBody = z
  .object({
    reasonCode: z.enum(Object.keys(MEMO_REASONS) as (keyof typeof MEMO_REASONS)[]),
    reason: z.string().trim().min(1).max(500),
    lines: Lines,
    /** The total the user saw; issuing is refused if the server computes another. */
    expectedTotal: z.string().regex(moneyPattern).optional(),
  })
  .strict();
export type MemoInput = z.infer<typeof MemoBody>;
