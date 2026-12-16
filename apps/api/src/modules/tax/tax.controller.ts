import { Body, Controller, Get, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { z } from 'zod';
import { auditView, type DiscountRule as RuleRow, type TaxRate } from '@eirs/db';
import {
  AppError,
  DISCOUNT_CATEGORIES,
  ELIGIBLE_FLAGS,
  EXCLUDED_FLAGS,
  manilaDate,
  moneyPattern,
  pricePattern,
  ratePattern,
  TAX_TYPES,
  PRODUCT_FLAGS,
  uuidv7,
  type ProductFlag,
} from '@eirs/shared';
import {
  compute,
  pickDiscountRows,
  pickDiscountRules,
  pickVatRate,
  TaxInputError,
  type DiscountRuleRow,
  type TaxLine,
  type VatRateRow,
} from '@eirs/tax-engine';
import { AuditService } from '../../common/audit.service.js';
import { auth, companyId } from '../../common/context.js';
import { RequirePermission } from '../../common/decorators.js';
import { TenantDb } from '../../common/tenant-db.js';
import { ZodPipe } from '../../common/zod.pipe.js';

const IdParam = z.object({ id: z.uuid() }).strict();
const IsoDate = z.iso.date();
const Rate = z
  .string()
  .regex(ratePattern, 'A rate such as 0.12')
  .refine((s) => Number(s) <= 1, 'At most 1');
const RateCreate = z.object({ vatRate: Rate, effectiveFrom: IsoDate }).strict();
const keys = <T extends object>(o: T) =>
  Object.keys(o) as [keyof T & string, ...(keyof T & string)[]];
const RuleCreate = z
  .object({
    category: z.enum(DISCOUNT_CATEGORIES),
    rate: Rate,
    vatExempt: z.boolean(),
    eligibleFlag: z.enum(keys(ELIGIBLE_FLAGS)),
    excludedFlags: z.array(z.enum(keys(EXCLUDED_FLAGS))).max(10),
    capAmount: z
      .string()
      .regex(moneyPattern)
      .refine((s) => !s.startsWith('-'))
      .nullable()
      .optional(),
    effectiveFrom: IsoDate,
  })
  .strict();

const Qty = z.string().regex(pricePattern);
const PreviewLine = z.union([
  z
    .object({
      productId: z.uuid(),
      qty: Qty,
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
const PreviewBody = z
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

const day = (d: Date) => d.toISOString().slice(0, 10);
const toDate = (s: string) => new Date(`${s}T00:00:00Z`);

const rateRow = (r: TaxRate): VatRateRow => ({
  companyId: r.companyId,
  vatRate: r.vatRate.toString(),
  effectiveFrom: day(r.effectiveFrom),
});

const ruleRow = (r: RuleRow): DiscountRuleRow => ({
  companyId: r.companyId,
  category: r.category,
  rate: r.rate.toString(),
  vatExempt: r.vatExempt,
  eligibleFlag: r.eligibleFlag as ProductFlag,
  excludedFlags: r.excludedFlags as ProductFlag[],
  capAmount: r.capAmount === null ? null : r.capAmount.toString(),
  effectiveFrom: day(r.effectiveFrom),
  active: r.active,
});

function ruleView(r: RuleRow) {
  return {
    id: r.id,
    system: r.companyId === null,
    approvedAt: r.approvedAt,
    ...ruleRow(r),
    companyId: undefined,
  };
}

/** New rules start today or later: issued documents keep the rules of their day. */
function notInThePast(effectiveFrom: string): void {
  if (effectiveFrom < manilaDate()) {
    throw new AppError(
      'VALIDATION_FAILED',
      'effectiveFrom',
      'The start date cannot be in the past.',
    );
  }
}

/** VAT rates, discount rules and the tax preview (module 9; system-design §6.3). */
@Controller('api/tax')
export class TaxController {
  constructor(
    @Inject(TenantDb) private readonly tdb: TenantDb,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  @Get('rates')
  @RequirePermission('tax.view')
  async rates() {
    const rows = await this.tdb.get().taxRate.findMany({ orderBy: { effectiveFrom: 'desc' } });
    const current = pickVatRate(rows.map(rateRow), manilaDate());
    return {
      current,
      items: rows.map((r) => ({
        id: r.id,
        system: r.companyId === null,
        vatRate: r.vatRate.toString(),
        effectiveFrom: day(r.effectiveFrom),
      })),
    };
  }

  @Post('rates')
  @RequirePermission('tax.manage')
  createRate(@Body(new ZodPipe(RateCreate)) b: z.infer<typeof RateCreate>) {
    notInThePast(b.effectiveFrom);
    return this.tdb.get().$transaction(async (tx) => {
      const taken = await tx.taxRate.findFirst({
        where: { companyId: companyId(), effectiveFrom: toDate(b.effectiveFrom) },
      });
      if (taken)
        throw new AppError('CONFLICT', 'effectiveFrom', 'A rate already starts on this date.');
      const by = auth().user.id;
      const row = await tx.taxRate.create({
        data: {
          id: uuidv7(),
          companyId: companyId(),
          vatRate: b.vatRate,
          effectiveFrom: toDate(b.effectiveFrom),
          approvedBy: by,
          createdBy: by,
        },
      });
      await this.audit.record(tx, {
        companyId: companyId(),
        module: 'tax',
        action: 'tax_rate.create',
        entityType: 'tax_rate',
        entityId: row.id,
        after: auditView(row),
      });
      return { id: row.id, vatRate: row.vatRate.toString(), effectiveFrom: b.effectiveFrom };
    });
  }

  @Get('discount-rules')
  @RequirePermission('tax.view')
  async rules() {
    const rows = await this.tdb.get().discountRule.findMany({
      orderBy: [{ category: 'asc' }, { effectiveFrom: 'desc' }],
    });
    const inForce = new Set(
      pickDiscountRows(
        rows.map((r) => ({ ...ruleRow(r), id: r.id })),
        manilaDate(),
      ).map((r) => r.id),
    );
    return rows.map((r) => ({ ...ruleView(r), inForce: inForce.has(r.id) }));
  }

  @Post('discount-rules')
  @RequirePermission('tax.manage')
  createRule(@Body(new ZodPipe(RuleCreate)) b: z.infer<typeof RuleCreate>) {
    notInThePast(b.effectiveFrom);
    return this.tdb.get().$transaction(async (tx) => {
      const taken = await tx.discountRule.findFirst({
        where: {
          companyId: companyId(),
          category: b.category,
          effectiveFrom: toDate(b.effectiveFrom),
        },
      });
      if (taken)
        throw new AppError(
          'CONFLICT',
          'effectiveFrom',
          'A rule of this category already starts on this date.',
        );
      const row = await tx.discountRule.create({
        data: {
          id: uuidv7(),
          companyId: companyId(),
          ...b,
          capAmount: b.capAmount ?? null,
          effectiveFrom: toDate(b.effectiveFrom),
          createdBy: auth().user.id,
        },
      });
      await this.audit.record(tx, {
        companyId: companyId(),
        module: 'tax',
        action: 'discount_rule.create',
        entityType: 'discount_rule',
        entityId: row.id,
        after: auditView(row),
      });
      return ruleView(row);
    });
  }

  /**
   * Accounting approves a rule. A system default is copied to this company as an approved rule
   * (the default itself never changes); a company's own rule is switched on.
   */
  @Post('discount-rules/:id/approve')
  @RequirePermission('tax.manage')
  @HttpCode(200)
  approve(@Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>) {
    return this.tdb.get().$transaction(async (tx) => {
      const rule = await tx.discountRule.findUnique({ where: { id: p.id } });
      if (!rule) throw new AppError('NOT_FOUND');
      const approval = { active: true, approvedBy: auth().user.id, approvedAt: new Date() };
      let row: RuleRow;
      if (rule.companyId === null) {
        const taken = await tx.discountRule.findFirst({
          where: {
            companyId: companyId(),
            category: rule.category,
            effectiveFrom: rule.effectiveFrom,
          },
        });
        if (taken)
          throw new AppError(
            'CONFLICT',
            undefined,
            'This rule was already added for your company.',
          );
        const { id: _id, createdAt: _c, companyId: _co, excludedFlags, ...copy } = rule;
        row = await tx.discountRule.create({
          data: {
            ...copy,
            excludedFlags: excludedFlags as string[],
            id: uuidv7(),
            companyId: companyId(),
            createdBy: auth().user.id,
            ...approval,
          },
        });
      } else {
        if (rule.active)
          throw new AppError('CONFLICT', undefined, 'This rule is already approved.');
        row = await tx.discountRule.update({ where: { id: rule.id }, data: approval });
      }
      await this.audit.record(tx, {
        companyId: companyId(),
        module: 'tax',
        action: 'discount_rule.approve',
        entityType: 'discount_rule',
        entityId: row.id,
        after: auditView(row),
      });
      return ruleView(row);
    });
  }

  /** Runs the engine on unsaved lines; nothing is stored. */
  @Post('preview')
  @RequirePermission('invoice.create')
  @HttpCode(200)
  async preview(@Body(new ZodPipe(PreviewBody)) b: z.infer<typeof PreviewBody>) {
    const db = this.tdb.get();
    const date = b.date ?? manilaDate();
    const [company, rates, rules] = await Promise.all([
      db.company.findUniqueOrThrow({ where: { id: companyId() } }),
      db.taxRate.findMany(),
      db.discountRule.findMany({ where: { active: true } }),
    ]);
    const vatRate = pickVatRate(rates.map(rateRow), date);
    if (vatRate === null)
      throw new AppError('VALIDATION_FAILED', 'date', 'No VAT rate applies on this date.');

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
        unitPrice: p.unitPrice.toString(),
        priceIncludesVat: p.priceIncludesVat,
        taxType: p.taxType,
        flags: p.discountFlags as ProductFlag[],
      };
    });
    const applicable = pickDiscountRules(rules.map(ruleRow), date);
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
          rules: applicable,
        }),
      };
    } catch (e) {
      if (e instanceof TaxInputError) throw new AppError('VALIDATION_FAILED', 'lines', e.message);
      throw e;
    }
  }
}
