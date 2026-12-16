import { Body, Controller, Get, Inject, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { auditView, type Product } from '@eirs/db';
import {
  AppError,
  Dec,
  formatQty,
  pricePattern,
  PRODUCT_FLAGS,
  TAX_TYPES,
  uuidv7,
} from '@eirs/shared';
import { AuditService } from '../../common/audit.service.js';
import { auth, companyId } from '../../common/context.js';
import { RequirePermission } from '../../common/decorators.js';
import { TenantDb } from '../../common/tenant-db.js';
import { ZodPipe } from '../../common/zod.pipe.js';

const text = (max: number) => z.string().trim().min(1).max(max);
const IdParam = z.object({ id: z.uuid() }).strict();
const Price = z
  .string()
  .regex(pricePattern, 'Up to 4 decimals')
  .refine((s) => !s.startsWith('-'), 'The price cannot be negative');
const Flags = z
  .array(z.enum(PRODUCT_FLAGS))
  .max(PRODUCT_FLAGS.length)
  .refine((a) => new Set(a).size === a.length, 'A flag is listed twice');

const ProductFields = {
  code: text(50),
  description: text(500),
  unit: text(20),
  unitPrice: Price,
  priceIncludesVat: z.boolean(),
  taxType: z.enum(TAX_TYPES),
  discountFlags: Flags,
};
const ProductCreate = z.object(ProductFields).strict();
const ProductPatch = z
  .object({ ...ProductFields, status: z.enum(['active', 'inactive']) })
  .partial()
  .strict();
const ListQuery = z
  .object({
    q: z.string().trim().max(100).optional(),
    status: z.enum(['active', 'inactive']).optional(),
    cursor: z.uuid().optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();

export function productView(p: Product) {
  const { companyId: _co, createdBy: _cb, updatedBy: _ub, unitPrice, ...rest } = p;
  return { ...rest, unitPrice: formatQty(new Dec(unitPrice.toString())) };
}

/** Products and services with their tax type and discount eligibility (module 5). */
@Controller('api/products')
export class ProductsController {
  constructor(
    @Inject(TenantDb) private readonly tdb: TenantDb,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  @Get()
  @RequirePermission('product.view')
  async list(@Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>) {
    const rows = await this.tdb.get().product.findMany({
      where: {
        ...(q.status ? { status: q.status } : {}),
        ...(q.cursor ? { id: { gt: q.cursor } } : {}),
        ...(q.q ? { OR: [{ code: { contains: q.q } }, { description: { contains: q.q } }] } : {}),
      },
      orderBy: { id: 'asc' },
      take: q.limit,
    });
    return {
      items: rows.map(productView),
      nextCursor: rows.length === q.limit ? rows[rows.length - 1]!.id : null,
    };
  }

  @Get(':id')
  @RequirePermission('product.view')
  async get(@Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>) {
    const row = await this.tdb.get().product.findUnique({ where: { id: p.id } });
    if (!row) throw new AppError('NOT_FOUND');
    return productView(row);
  }

  @Post()
  @RequirePermission('product.manage')
  create(@Body(new ZodPipe(ProductCreate)) b: z.infer<typeof ProductCreate>) {
    return this.tdb.get().$transaction(async (tx) => {
      const exists = await tx.product.findFirst({ where: { code: b.code }, select: { id: true } });
      if (exists)
        throw new AppError('CONFLICT', 'code', 'A product with this code already exists.');
      const by = auth().user.id;
      const row = await tx.product.create({
        data: { id: uuidv7(), companyId: companyId(), ...b, createdBy: by, updatedBy: by },
      });
      await this.audit.record(tx, {
        companyId: companyId(),
        module: 'products',
        action: 'product.create',
        entityType: 'product',
        entityId: row.id,
        after: auditView(row),
      });
      return productView(row);
    });
  }

  @Patch(':id')
  @RequirePermission('product.manage')
  patch(
    @Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>,
    @Body(new ZodPipe(ProductPatch)) b: z.infer<typeof ProductPatch>,
  ) {
    return this.tdb.get().$transaction(async (tx) => {
      const before = await tx.product.findUnique({ where: { id: p.id } });
      if (!before) throw new AppError('NOT_FOUND');
      if (b.code && b.code !== before.code) {
        const exists = await tx.product.findFirst({
          where: { code: b.code },
          select: { id: true },
        });
        if (exists)
          throw new AppError('CONFLICT', 'code', 'A product with this code already exists.');
      }
      const after = await tx.product.update({
        where: { id: p.id },
        data: { ...b, updatedBy: auth().user.id },
      });
      await this.audit.record(tx, {
        companyId: companyId(),
        module: 'products',
        action: 'product.update',
        entityType: 'product',
        entityId: p.id,
        before: auditView(before),
        after: auditView(after),
      });
      return productView(after);
    });
  }
}
