/** The tax engine on unsaved lines, for the editing screens (system-design §6.3). */
import { z } from 'zod';
import type { TenantClient } from '@eirs/db';
import {
  AppError,
  DISCOUNT_CATEGORIES,
  manilaDate,
  moneyPattern,
  pricePattern,
  PRODUCT_FLAGS,
  TAX_TYPES,
  type ProductFlag,
} from '@eirs/shared';
import { compute, TaxInputError, type TaxLine } from '@eirs/tax-engine';
import { companyId } from '../../common/context.js';
import { loadTaxContext } from './tax-context.js';

const IsoDate = z.iso.date();
const Qty = z.string().regex(pricePattern);
const PreviewLine = z.union([
  z
    .object({
      productId: z.uuid(),
      qty: Qty,
      unitPrice: Qty.optional(),
      lineDiscount: z.string().regex(moneyPattern).optional(),
    })
    .strict(),
  z
    .object({
      qty: Qty,
      unitPrice: Qty,
      priceIncludesVat: z.boolean(),
      taxType: z.enum(TAX_TYPES),
      lineDiscount: z.string().regex(moneyPattern).optional(),
      flags: z.array(z.enum(PRODUCT_FLAGS)).max(10).optional(),
    })
    .strict(),
]);
export const PreviewBody = z
  .object({
    date: IsoDate.optional(),
    lines: z.array(PreviewLine).min(1).max(1000),
    claims: z
      .array(
        z
          .object({
            category: z.enum(DISCOUNT_CATEGORIES),
            lineNos: z.array(z.number().int().min(1)).min(1).max(1000),
            diners: z.number().int().min(1).max(500).optional(),
          })
          .strict(),
      )
      .max(100)
      .optional(),
  })
  .strict();

export async function previewTax(db: TenantClient, b: z.infer<typeof PreviewBody>) {
  const date = b.date ?? manilaDate();
  const [company, tax] = await Promise.all([
    db.company.findUniqueOrThrow({ where: { id: companyId() } }),
    loadTaxContext(db, date),
  ]);
  const { vatRate } = tax;

  const ids = b.lines.flatMap((l) => ('productId' in l ? [l.productId] : []));
  const products = new Map(
    (await db.product.findMany({ where: { id: { in: ids }, status: 'active' } })).map((p) => [
      p.id,
      p,
    ]),
  );
  const lines: TaxLine[] = b.lines.map((l) => {
    if (!('productId' in l)) return l;
    const p = products.get(l.productId);
    if (!p) throw new AppError('NOT_FOUND', 'productId', 'A product on a line is not available.');
    return {
      qty: l.qty,
      lineDiscount: l.lineDiscount,
      unitPrice: l.unitPrice ?? p.unitPrice.toString(),
      priceIncludesVat: p.priceIncludesVat,
      taxType: p.taxType,
      flags: p.discountFlags as ProductFlag[],
    };
  });
  try {
    return {
      date,
      vatRate,
      vatRegistered: company.vatRegistered,
      ...compute({
        vatRegistered: company.vatRegistered,
        vatRate,
        lines,
        claims: b.claims,
        rules: tax.rules,
      }),
    };
  } catch (e) {
    if (e instanceof TaxInputError) throw new AppError('VALIDATION_FAILED', 'lines', e.message);
    throw e;
  }
}
