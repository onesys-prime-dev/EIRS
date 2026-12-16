/**
 * The test company (SEC-API-4): a copy of the company's set-up, with its own numbers and the fake
 * BIR, where a POS can be tried out without making real invoices.
 */
import { Controller, Get, HttpCode, Inject, Post } from '@nestjs/common';
import { ensureChainHead, type PrismaClient } from '@eirs/db';
import { AppError, uuidv7 } from '@eirs/shared';
import { AuditService } from '../../common/audit.service.js';
import { auth, companyId } from '../../common/context.js';
import { RequirePermission } from '../../common/decorators.js';
import { PRISMA } from '../../config.js';

/** Shown in front of the company name on every screen, report and printout. */
const TEST_PREFIX = 'TEST - ';

@Controller('api/sandbox')
export class SandboxController {
  constructor(
    @Inject(PRISMA) private readonly db: PrismaClient,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  @Get()
  @RequirePermission('apikey.manage')
  async get() {
    const company = await this.db.company.findUniqueOrThrow({
      where: { id: companyId() },
      include: { sandboxes: { select: { id: true, registeredName: true } } },
    });
    const sandbox = company.sandboxes[0];
    return {
      isSandbox: Boolean(company.sandboxOf),
      sandbox: sandbox ? { companyId: sandbox.id, name: sandbox.registeredName } : null,
    };
  }

  @Post()
  @RequirePermission('apikey.manage')
  @HttpCode(201)
  async create() {
    const parentId = companyId();
    const by = auth().user.id;
    const id = uuidv7();
    await ensureChainHead(this.db, id);

    // Every query below names its company: this is the one place that reads one and writes another.
    await this.db.$transaction(
      async (tx) => {
        // Locked so two requests cannot make two test companies.
        await tx.$queryRaw`SELECT id FROM companies WHERE id = ${parentId} FOR UPDATE`;
        const parent = await tx.company.findUniqueOrThrow({ where: { id: parentId } });
        if (parent.sandboxOf) {
          throw new AppError('CONFLICT', undefined, 'This is already the test company.');
        }
        if (await tx.company.findFirst({ where: { sandboxOf: parentId } })) {
          throw new AppError('CONFLICT', undefined, 'This company already has a test company.');
        }

        const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...copy } = parent;
        await tx.company.create({
          data: {
            ...copy,
            id,
            registeredName: `${TEST_PREFIX}${parent.registeredName}`.slice(0, 255),
            tradeName: parent.tradeName && `${TEST_PREFIX}${parent.tradeName}`.slice(0, 255),
            eisCertNumber: parent.eisCertNumber ?? '99999999',
            permitToTransmitNo: null,
            pttDate: null,
            birEnvironment: 'fake',
            accessMode: 'active',
            sandboxOf: parentId,
            createdBy: by,
            updatedBy: by,
          },
        });

        const branches = await tx.branch.findMany({ where: { companyId: parentId } });
        const branchIds = new Map(branches.map((b) => [b.id, uuidv7()]));
        await tx.branch.createMany({
          data: branches.map(({ createdAt: _c, updatedAt: _u, ...b }) => ({
            ...b,
            id: branchIds.get(b.id)!,
            companyId: id,
            createdBy: by,
            updatedBy: by,
          })),
        });

        const series = await tx.documentSeries.findMany({
          where: {
            companyId: parentId,
            status: 'active',
            docType: { in: ['INVOICE', 'CREDIT_MEMO'] },
          },
        });
        await tx.documentSeries.createMany({
          data: series.map((s) => ({
            id: uuidv7(),
            companyId: id,
            branchId: branchIds.get(s.branchId)!,
            docType: s.docType,
            // "T-" keeps a test number from being taken for a real one.
            prefix: `T-${s.prefix}`.slice(0, 10),
            padding: s.padding,
            startNumber: 1n,
            nextNumber: 1n,
            createdBy: by,
            updatedBy: by,
          })),
        });

        const products = await tx.product.findMany({ where: { companyId: parentId } });
        await tx.product.createMany({
          data: products.map(({ createdAt: _c, updatedAt: _u, discountFlags, ...p }) => ({
            ...p,
            discountFlags: discountFlags ?? [],
            id: uuidv7(),
            companyId: id,
            createdBy: by,
            updatedBy: by,
          })),
        });

        const rates = await tx.taxRate.findMany({
          where: { companyId: parentId, approvedBy: { not: null } },
        });
        await tx.taxRate.createMany({
          data: rates.map(({ createdAt: _c, ...r }) => ({ ...r, id: uuidv7(), companyId: id })),
        });
        const rules = await tx.discountRule.findMany({
          where: { companyId: parentId, approvedBy: { not: null } },
        });
        await tx.discountRule.createMany({
          data: rules.map(({ createdAt: _c, excludedFlags, ...r }) => ({
            ...r,
            excludedFlags: excludedFlags ?? [],
            id: uuidv7(),
            companyId: id,
          })),
        });

        const admins = await tx.userMembership.findMany({
          where: { companyId: parentId, status: 'active', role: { code: 'client_admin' } },
        });
        await tx.userMembership.createMany({
          data: admins.map((m) => ({
            id: uuidv7(),
            companyId: id,
            userId: m.userId,
            roleId: m.roleId,
            createdBy: by,
            updatedBy: by,
          })),
        });

        for (const [chain, entityId] of [
          [parentId, id],
          [id, id],
        ] as const) {
          await this.audit.record(tx, {
            companyId: chain,
            module: 'integration',
            action: 'company.sandbox_create',
            entityType: 'company',
            entityId,
            after: { sandboxOf: parentId },
          });
        }
      },
      { timeout: 60_000, maxWait: 30_000 },
    );
    return { companyId: id };
  }
}
