import { z } from 'zod';
import {
  DISCOUNT_CATEGORIES,
  moneyPattern,
  pricePattern,
  TAX_TYPES,
  type DiscountCategory,
} from '@eirs/shared';

const text = (max: number) => z.string().trim().min(1).max(max);
const optText = (max: number) => z.string().trim().max(max).nullable().optional();
const Qty = z.string().regex(pricePattern, 'Up to 4 decimals');
const Discount = z.string().regex(moneyPattern, 'Up to 2 decimals');

/** A catalogued item. Its description, tax type and discount flags come from the product. */
const ProductLine = z
  .object({
    productId: z.uuid(),
    qty: Qty,
    /** The price charged, when it differs from the product's price. */
    unitPrice: Qty.optional(),
    lineDiscount: Discount.optional(),
  })
  .strict();

/** A typed-in item. It never qualifies for a special discount. */
const FreeLine = z
  .object({
    description: text(500),
    unit: text(20),
    qty: Qty,
    unitPrice: Qty,
    priceIncludesVat: z.boolean(),
    taxType: z.enum(TAX_TYPES),
    lineDiscount: Discount.optional(),
  })
  .strict();

const Claim = z
  .object({
    category: z.enum(DISCOUNT_CATEGORIES),
    /** Only the holder's name, ID type and ID number are kept (NPC Circular 2026-02). */
    idType: text(50),
    idNumber: text(50),
    holderName: text(255),
    childName: optText(255),
    lineNos: z.array(z.number().int().min(1)).min(1).max(1000),
    diners: z.number().int().min(1).max(500).nullable().optional(),
  })
  .strict()
  .refine((c) => c.category !== 'SP' || Boolean(c.childName), {
    message: "Enter the child's name for a Solo Parent discount",
    path: ['childName'],
  });

export const DraftBody = z
  .object({
    branchId: z.uuid(),
    /** A saved customer; leave empty for a walk-in buyer. */
    customerId: z.uuid().nullable().optional(),
    buyerName: optText(255),
    buyerAddress: optText(500),
    buyerTin: z
      .string()
      .regex(/^[\d\s-]{9,20}$/, 'Enter the TIN digits')
      .nullable()
      .optional(),
    notes: optText(500),
    /** An earlier invoice this one adds charges to. */
    referencesInvoiceId: z.uuid().nullable().optional(),
    lines: z
      .array(z.union([ProductLine, FreeLine]))
      .min(1)
      .max(1000),
    claims: z.array(Claim).max(100).default([]),
  })
  .strict();
export type DraftInput = z.infer<typeof DraftBody>;

export const IssueBody = z
  .object({
    /** The total the user saw; issuing is refused if the server computes another. */
    expectedTotalDue: z.string().regex(moneyPattern).optional(),
  })
  .strict();

/** A replacement for a manual invoice issued while the system was down (RMC 98-2026). */
export const ReplacementBody = DraftBody.extend({
  manualInvoiceNo: text(50),
  manualInvoiceDate: z.iso.date(),
  expectedTotalDue: z.string().regex(moneyPattern).optional(),
}).strict();

export const CancelBody = z.object({ reason: text(500) }).strict();

export const IdParam = z.object({ id: z.uuid() }).strict();

export const CLAIM_REASONS: Record<string, string> = {
  not_eligible: 'the item does not qualify',
  excluded_item: 'the item is left out of this discount',
  no_rule: 'no approved discount rule applies today (see Settings → Tax)',
};

export type { DiscountCategory };
