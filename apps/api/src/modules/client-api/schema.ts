/** What a POS or accounting system sends (api-and-screens §3). Amounts are strings. */
import { z } from 'zod';
import { DISCOUNT_CATEGORIES, moneyPattern, pricePattern } from '@eirs/shared';
import { MemoBody } from '../memos/memo.schema.js';

const text = (max: number) => z.string().trim().min(1).max(max);
const Money2 = z.string().regex(moneyPattern, 'A decimal string with up to 2 decimals');
const Price = z.string().regex(pricePattern, 'A decimal string with up to 4 decimals');

export const PosReference = z
  .string()
  .regex(/^[A-Za-z0-9._:/#-]{1,100}$/, 'Letters, digits and . _ : / # - (up to 100)');

export const SaleBody = z
  .object({
    posReference: PosReference,
    /** When the sale happened; left out, now. */
    soldAt: z.iso.datetime({ offset: true }).optional(),
    customer: z
      .object({
        name: text(255).optional(),
        address: text(500).optional(),
        tin: z
          .string()
          .regex(/^[\d\s-]{9,20}$/, 'Enter the TIN digits')
          .optional(),
      })
      .strict()
      .optional(),
    lines: z
      .array(
        z
          .object({
            productCode: text(50),
            qty: Price,
            unitPrice: Price.optional(),
            lineDiscount: Money2.optional(),
          })
          .strict(),
      )
      .min(1)
      .max(1000),
    discountClaims: z
      .array(
        z
          .object({
            category: z.enum(DISCOUNT_CATEGORIES),
            idType: text(50),
            idNumber: text(50),
            holderName: text(255),
            childName: text(255).optional(),
            lineNos: z.array(z.number().int().min(1)).min(1).max(1000),
            diners: z.number().int().min(1).max(500).optional(),
          })
          .strict()
          .refine((c) => c.category !== 'SP' || Boolean(c.childName), {
            message: "Enter the child's name for a Solo Parent discount",
            path: ['childName'],
          }),
      )
      .max(100)
      .default([]),
    expectedTotals: z
      .object({
        totalAmountDue: Money2,
        vatAmount: Money2.optional(),
        vatableSales: Money2.optional(),
        vatExemptSales: Money2.optional(),
        zeroRatedSales: Money2.optional(),
      })
      .strict(),
    notes: text(500).optional(),
  })
  .strict();
export type Sale = z.infer<typeof SaleBody>;

export const ApiMemoBody = MemoBody.omit({ expectedTotal: true }).extend({
  posReference: PosReference,
  expectedTotal: Money2.optional(),
});
export type ApiMemo = z.infer<typeof ApiMemoBody>;
