import { Body, Controller, Get, Inject, Param, Patch, Post } from '@nestjs/common';
import { z } from 'zod';
import { auditView } from '@eirs/db';
import { AppError, uuidv7 } from '@eirs/shared';
import { AuditService } from '../../common/audit.service.js';
import { auth, companyId } from '../../common/context.js';
import { RequirePermission } from '../../common/decorators.js';
import { LicenseService } from '../../common/license.service.js';
import { TenantDb } from '../../common/tenant-db.js';
import { ZodPipe } from '../../common/zod.pipe.js';

const text = (max: number) => z.string().trim().min(1).max(max);
const optText = (max: number) => z.string().trim().max(max).nullable().optional();
const BranchCode = z.string().regex(/^\d{5}$/, 'Branch code is 5 digits');
const IdParam = z.object({ id: z.uuid() }).strict();
const isoDate = z.iso.date();

/** TIN and head-office code are set when the company is onboarded and are not editable here. */
const CompanyPatch = z
  .object({
    registeredName: text(255),
    tradeName: optText(255),
    rdoCode: z.string().regex(/^\d{3,5}$/),
    addressLine: text(255),
    barangay: optText(100),
    city: text(100),
    province: text(100),
    zip: z.string().regex(/^\d{4}$/),
    vatRegistered: z.boolean(),
    businessStyle: optText(255),
    ptiNumber: optText(50),
    ptiDate: isoDate.nullable().optional(),
    eisCertNumber: z
      .string()
      .regex(/^\d{8}$/)
      .nullable()
      .optional(),
    acknowledgementCertNo: optText(50),
    acknowledgementCertDate: isoDate.nullable().optional(),
  })
  .partial()
  .strict();

const BranchCreate = z
  .object({
    branchCode: BranchCode,
    name: text(255),
    addressLine: text(255),
    barangay: optText(100),
    city: text(100),
    province: text(100),
    zip: z.string().regex(/^\d{4}$/),
  })
  .strict();
const BranchPatch = BranchCreate.omit({ branchCode: true })
  .extend({ status: z.enum(['active', 'inactive']) })
  .partial()
  .strict();

const SeriesCreate = z
  .object({
    branchId: z.uuid(),
    docType: z.enum(['INVOICE', 'CREDIT_MEMO']), // DEBIT_MEMO stays off (JSON v2.1)
    prefix: z.string().regex(/^[A-Z0-9-]{0,10}$/),
    padding: z.number().int().min(4).max(18),
    startNumber: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    endNumber: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).nullable().optional(),
  })
  .strict()
  .refine((s) => s.endNumber == null || s.endNumber >= s.startNumber, {
    message: 'End must not be below start',
    path: ['endNumber'],
  });
/** After set-up only the range end and closing can change (grants and triggers enforce it too). */
const SeriesPatch = z
  .object({
    endNumber: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).nullable().optional(),
    status: z.literal('closed').optional(),
  })
  .strict();

const dateOrNull = (v: string | null | undefined) =>
  v === undefined ? undefined : v === null ? null : new Date(`${v}T00:00:00Z`);

function seriesView(
  s: { nextNumber: bigint; startNumber: bigint; endNumber: bigint | null } & Record<
    string,
    unknown
  >,
) {
  return {
    ...s,
    startNumber: s.startNumber.toString(),
    nextNumber: s.nextNumber.toString(),
    endNumber: s.endNumber?.toString() ?? null,
  };
}

@Controller('api')
export class CompanyController {
  constructor(
    @Inject(TenantDb) private readonly tdb: TenantDb,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(LicenseService) private readonly licenses: LicenseService,
  ) {}

  // ───────── company ─────────

  @Get('company')
  @RequirePermission('company.view')
  async getCompany() {
    return this.tdb.get().company.findUniqueOrThrow({ where: { id: companyId() } });
  }

  @Patch('company')
  @RequirePermission('company.manage')
  async patchCompany(@Body(new ZodPipe(CompanyPatch)) b: z.infer<typeof CompanyPatch>) {
    const db = this.tdb.get();
    return db.$transaction(async (tx) => {
      const before = await tx.company.findUniqueOrThrow({ where: { id: companyId() } });
      const after = await tx.company.update({
        where: { id: companyId() },
        data: {
          ...b,
          ptiDate: dateOrNull(b.ptiDate),
          acknowledgementCertDate: dateOrNull(b.acknowledgementCertDate),
          updatedBy: auth().user.id,
        },
      });
      await this.audit.record(tx, {
        companyId: companyId(),
        module: 'company',
        action: 'company.update',
        entityType: 'company',
        entityId: after.id,
        before: auditView(before),
        after: auditView(after),
      });
      return after;
    });
  }

  // ───────── branches ─────────

  @Get('branches')
  @RequirePermission('company.view')
  listBranches() {
    return this.tdb.get().branch.findMany({ orderBy: { branchCode: 'asc' } });
  }

  @Get('branches/:id')
  @RequirePermission('company.view')
  async getBranch(@Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>) {
    const b = await this.tdb.get().branch.findUnique({ where: { id: p.id } });
    if (!b) throw new AppError('NOT_FOUND');
    return b;
  }

  @Post('branches')
  @RequirePermission('company.manage')
  async createBranch(@Body(new ZodPipe(BranchCreate)) b: z.infer<typeof BranchCreate>) {
    await this.licenses.checkNewBranch(companyId());
    return this.tdb.get().$transaction(async (tx) => {
      const by = auth().user.id;
      const row = await tx.branch.create({
        data: {
          id: uuidv7(),
          companyId: companyId(),
          ...b,
          isHeadOffice: false,
          createdBy: by,
          updatedBy: by,
        },
      });
      await this.audit.record(tx, {
        companyId: companyId(),
        module: 'company',
        action: 'branch.create',
        entityType: 'branch',
        entityId: row.id,
        after: auditView(row),
      });
      return row;
    });
  }

  @Patch('branches/:id')
  @RequirePermission('company.manage')
  patchBranch(
    @Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>,
    @Body(new ZodPipe(BranchPatch)) b: z.infer<typeof BranchPatch>,
  ) {
    return this.tdb.get().$transaction(async (tx) => {
      const before = await tx.branch.findUnique({ where: { id: p.id } });
      if (!before) throw new AppError('NOT_FOUND');
      if (before.isHeadOffice && b.status === 'inactive')
        throw new AppError(
          'VALIDATION_FAILED',
          'status',
          'The head office cannot be made inactive.',
        );
      const after = await tx.branch.update({
        where: { id: p.id },
        data: { ...b, updatedBy: auth().user.id },
      });
      await this.audit.record(tx, {
        companyId: companyId(),
        module: 'company',
        action: 'branch.update',
        entityType: 'branch',
        entityId: p.id,
        before: auditView(before),
        after: auditView(after),
      });
      return after;
    });
  }

  // ───────── number series ─────────

  @Get('series')
  @RequirePermission('company.view')
  async listSeries() {
    const rows = await this.tdb.get().documentSeries.findMany({
      orderBy: [{ branchId: 'asc' }, { docType: 'asc' }, { createdAt: 'desc' }],
    });
    return rows.map(seriesView);
  }

  @Post('series')
  @RequirePermission('company.manage')
  createSeries(@Body(new ZodPipe(SeriesCreate)) b: z.infer<typeof SeriesCreate>) {
    return this.tdb.get().$transaction(async (tx) => {
      const branch = await tx.branch.findUnique({ where: { id: b.branchId } });
      if (!branch) throw new AppError('NOT_FOUND', 'branchId');
      const active = await tx.documentSeries.findFirst({
        where: { branchId: b.branchId, docType: b.docType, status: 'active' },
      });
      if (active)
        throw new AppError(
          'CONFLICT',
          'docType',
          'Close the active series for this branch and type first.',
        );
      const row = await tx.documentSeries.create({
        data: {
          id: uuidv7(),
          companyId: companyId(),
          branchId: b.branchId,
          docType: b.docType,
          prefix: b.prefix,
          padding: b.padding,
          startNumber: BigInt(b.startNumber),
          nextNumber: BigInt(b.startNumber),
          endNumber: b.endNumber == null ? null : BigInt(b.endNumber),
          createdBy: auth().user.id,
          updatedBy: auth().user.id,
        },
      });
      const view = seriesView(row);
      await this.audit.record(tx, {
        companyId: companyId(),
        module: 'company',
        action: 'series.create',
        entityType: 'document_series',
        entityId: row.id,
        after: view,
      });
      return view;
    });
  }

  @Patch('series/:id')
  @RequirePermission('company.manage')
  patchSeries(
    @Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>,
    @Body(new ZodPipe(SeriesPatch)) b: z.infer<typeof SeriesPatch>,
  ) {
    return this.tdb.get().$transaction(async (tx) => {
      const before = await tx.documentSeries.findUnique({ where: { id: p.id } });
      if (!before) throw new AppError('NOT_FOUND');
      if (before.status === 'closed')
        throw new AppError('CONFLICT', 'status', 'This series is closed.');
      if (b.endNumber != null && BigInt(b.endNumber) < before.nextNumber - 1n) {
        throw new AppError(
          'VALIDATION_FAILED',
          'endNumber',
          'The range end is below numbers already used.',
        );
      }
      const after = await tx.documentSeries.update({
        where: { id: p.id },
        data: {
          ...(b.endNumber !== undefined
            ? { endNumber: b.endNumber === null ? null : BigInt(b.endNumber) }
            : {}),
          ...(b.status ? { status: b.status } : {}),
          updatedBy: auth().user.id,
        },
      });
      await this.audit.record(tx, {
        companyId: companyId(),
        module: 'company',
        action: b.status === 'closed' ? 'series.close' : 'series.update',
        entityType: 'document_series',
        entityId: p.id,
        before: seriesView(before),
        after: seriesView(after),
      });
      return seriesView(after);
    });
  }
}
