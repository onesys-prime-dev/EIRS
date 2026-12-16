import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { blindIndex, decryptField, encryptField, normalizeTin } from '@eirs/crypto';
import { auditView, type Customer } from '@eirs/db';
import { AppError, CUSTOMER_CATEGORIES, uuidv7 } from '@eirs/shared';
import { AuditService } from '../../common/audit.service.js';
import { auth, companyId } from '../../common/context.js';
import { RequirePermission } from '../../common/decorators.js';
import { TenantDb } from '../../common/tenant-db.js';
import { ZodPipe } from '../../common/zod.pipe.js';
import { CONFIG, type AppConfig } from '../../config.js';

const text = (max: number) => z.string().trim().min(1).max(max);
const optText = (max: number) => z.string().trim().max(max).nullable().optional();
const IdParam = z.object({ id: z.uuid() }).strict();

const CustomerFields = {
  code: optText(50),
  name: text(255),
  /** 9 digits, or with the branch code (12 or 14 digits); dashes allowed. null clears it. */
  tin: z
    .string()
    .regex(/^[\d\s-]{9,20}$/, 'Enter the TIN digits')
    .nullable()
    .optional(),
  branchCode: z
    .string()
    .regex(/^\d{5}$/, 'Branch code is 5 digits')
    .nullable()
    .optional(),
  addressLine: optText(255),
  barangay: optText(100),
  city: optText(100),
  province: optText(100),
  zip: z
    .string()
    .regex(/^\d{4}$/, 'ZIP code is 4 digits')
    .nullable()
    .optional(),
  category: z.enum(CUSTOMER_CATEGORIES),
  email: z.string().trim().toLowerCase().email().max(254).nullable().optional(),
};
const CustomerCreate = z.object(CustomerFields).strict();
const CustomerPatch = z
  .object({ ...CustomerFields, status: z.enum(['active', 'inactive']) })
  .partial()
  .strict();
const ListQuery = z
  .object({
    status: z.enum(['active', 'inactive']).optional(),
    cursor: z.uuid().optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();
const SearchBody = z
  .object({ tin: z.string().max(20).optional(), name: z.string().trim().max(255).optional() })
  .strict()
  .refine((b) => Boolean(b.tin) !== Boolean(b.name), { message: 'Search by TIN or by name' });

/** Splits "123-456-789-00000" into the 9-digit TIN and the 5-digit branch code. */
function splitTin(raw: string, branch: string | null | undefined) {
  const digits = normalizeTin(raw);
  if (![9, 12, 14].includes(digits.length)) {
    throw new AppError(
      'VALIDATION_FAILED',
      'tin',
      'A TIN has 9 digits, or 12 or 14 with the branch code.',
    );
  }
  const tin = digits.slice(0, 9);
  const suffix = digits.length > 9 ? digits.slice(9).padStart(5, '0') : null;
  if (suffix && branch && suffix !== branch) {
    throw new AppError(
      'VALIDATION_FAILED',
      'branchCode',
      'The branch code does not match the TIN.',
    );
  }
  return { tin, branchCode: suffix ?? branch ?? null };
}

const formatTin = (t: string) => `${t.slice(0, 3)}-${t.slice(3, 6)}-${t.slice(6)}`;

/**
 * Customers (module 4). The TIN is encrypted with a blind index for search (SEC-CR-2, CR-3).
 * Lists show it masked; the single-record view shows it in full.
 */
@Controller('api/customers')
export class CustomersController {
  constructor(
    @Inject(TenantDb) private readonly tdb: TenantDb,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(CONFIG) private readonly cfg: AppConfig,
  ) {}

  /** The company is part of the input so equal TINs in two companies do not look equal. */
  private bidx(tin: string) {
    return blindIndex(this.cfg.blindIndexKey, `${companyId()}|customers.tin|${tin}`);
  }

  private tinContext(rowId: string) {
    return { companyId: companyId(), table: 'customers', column: 'tin', rowId };
  }

  private view(c: Customer, full: boolean) {
    const { tinEnc, tinBidx: _bidx, companyId: _co, createdBy: _cb, updatedBy: _ub, ...rest } = c;
    const tin = tinEnc ? decryptField(this.cfg.fieldKeys, tinEnc, this.tinContext(c.id)) : null;
    return {
      ...rest,
      tin: tin === null ? null : full ? formatTin(tin) : `***-***-${tin.slice(6)}`,
    };
  }

  private forAudit(c: Customer) {
    const { tinBidx: _bidx, ...rest } = c;
    return auditView(rest, ['tinEnc']);
  }

  /** Refuses a second customer with the same TIN and branch code. */
  private async checkTinFree(tinBidx: Buffer<ArrayBuffer>, branchCode: string, exceptId?: string) {
    const other = await this.tdb.get().customer.findFirst({
      where: { tinBidx, branchCode, ...(exceptId ? { NOT: { id: exceptId } } : {}) },
      select: { id: true, name: true },
    });
    if (other) {
      throw new AppError(
        'CONFLICT',
        'tin',
        `A customer with this TIN already exists: ${other.name}.`,
      );
    }
  }

  @Get()
  @RequirePermission('customer.view')
  async list(@Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>) {
    const rows = await this.tdb.get().customer.findMany({
      where: {
        ...(q.status ? { status: q.status } : {}),
        ...(q.cursor ? { id: { gt: q.cursor } } : {}),
      },
      orderBy: { id: 'asc' },
      take: q.limit,
    });
    return {
      items: rows.map((r) => this.view(r, false)),
      nextCursor: rows.length === q.limit ? rows[rows.length - 1]!.id : null,
    };
  }

  /** Search is a POST so TINs and names stay out of URLs and web server logs. */
  @Post('search')
  @RequirePermission('customer.view')
  @HttpCode(200)
  async search(@Body(new ZodPipe(SearchBody)) b: z.infer<typeof SearchBody>) {
    const where = b.tin
      ? { tinBidx: this.bidx(splitTin(b.tin, null).tin) }
      : { name: { contains: b.name! } };
    const rows = await this.tdb
      .get()
      .customer.findMany({ where, orderBy: { name: 'asc' }, take: 50 });
    return { items: rows.map((r) => this.view(r, false)) };
  }

  @Get(':id')
  @RequirePermission('customer.view')
  async get(@Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>) {
    const c = await this.tdb.get().customer.findUnique({ where: { id: p.id } });
    if (!c) throw new AppError('NOT_FOUND');
    return this.view(c, true);
  }

  @Post()
  @RequirePermission('customer.manage')
  async create(@Body(new ZodPipe(CustomerCreate)) b: z.infer<typeof CustomerCreate>) {
    const id = uuidv7();
    const by = auth().user.id;
    const { tin, branchCode, ...rest } = b;
    let tinData: { tinEnc: Buffer<ArrayBuffer> | null; tinBidx: Buffer<ArrayBuffer> | null } = {
      tinEnc: null,
      tinBidx: null,
    };
    let branch = branchCode ?? null;
    if (tin) {
      const parts = splitTin(tin, branchCode);
      branch = parts.branchCode ?? '00000';
      tinData = {
        tinEnc: encryptField(this.cfg.fieldKeys, parts.tin, this.tinContext(id)),
        tinBidx: this.bidx(parts.tin),
      };
      await this.checkTinFree(tinData.tinBidx!, branch);
    }
    const row = await this.tdb.get().$transaction(async (tx) => {
      const c = await tx.customer.create({
        data: {
          id,
          companyId: companyId(),
          ...rest,
          code: rest.code || null,
          ...tinData,
          branchCode: branch,
          createdBy: by,
          updatedBy: by,
        },
      });
      await this.audit.record(tx, {
        companyId: companyId(),
        module: 'customers',
        action: 'customer.create',
        entityType: 'customer',
        entityId: id,
        after: this.forAudit(c),
      });
      return c;
    });
    return this.view(row, true);
  }

  @Patch(':id')
  @RequirePermission('customer.manage')
  async patch(
    @Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>,
    @Body(new ZodPipe(CustomerPatch)) b: z.infer<typeof CustomerPatch>,
  ) {
    const before = await this.tdb.get().customer.findUnique({ where: { id: p.id } });
    if (!before) throw new AppError('NOT_FOUND');
    const { tin, branchCode, ...rest } = b;
    const data: Record<string, unknown> = { ...rest, updatedBy: auth().user.id };
    if (rest.code !== undefined) data.code = rest.code || null;
    if (branchCode !== undefined) data.branchCode = branchCode;
    if (tin === null) {
      data.tinEnc = null;
      data.tinBidx = null;
    } else if (tin !== undefined) {
      const parts = splitTin(tin, branchCode);
      data.tinEnc = encryptField(this.cfg.fieldKeys, parts.tin, this.tinContext(p.id));
      data.tinBidx = this.bidx(parts.tin);
      // A new TIN without a branch code keeps the one already on file.
      data.branchCode = parts.branchCode ?? before.branchCode ?? '00000';
    }
    const bidx = (
      data.tinBidx === undefined ? before.tinBidx : data.tinBidx
    ) as Buffer<ArrayBuffer> | null;
    const code = (data.branchCode === undefined ? before.branchCode : data.branchCode) as
      string | null;
    if (bidx && (tin !== undefined || branchCode !== undefined)) {
      await this.checkTinFree(Buffer.from(bidx), code ?? '00000', p.id);
      data.branchCode = code ?? '00000';
    }
    const after = await this.tdb.get().$transaction(async (tx) => {
      const c = await tx.customer.update({ where: { id: p.id }, data });
      await this.audit.record(tx, {
        companyId: companyId(),
        module: 'customers',
        action: 'customer.update',
        entityType: 'customer',
        entityId: p.id,
        before: this.forAudit(before),
        after: this.forAudit(c),
      });
      return c;
    });
    return this.view(after, true);
  }
}
