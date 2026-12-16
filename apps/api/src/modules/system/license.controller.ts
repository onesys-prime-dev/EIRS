/** The licence screen of a client-installed server. Works while read-only, so it can be fixed. */
import { Body, Controller, Get, HttpCode, Inject, Post } from '@nestjs/common';
import { z } from 'zod';
import type { PrismaClient } from '@eirs/db';
import { AuditService } from '../../common/audit.service.js';
import { companyId } from '../../common/context.js';
import { RequirePermission } from '../../common/decorators.js';
import { LicenseService } from '../../common/license.service.js';
import { ZodPipe } from '../../common/zod.pipe.js';
import { CONFIG, PRISMA, type AppConfig } from '../../config.js';

const LoadBody = z.object({ license: z.string().trim().min(20).max(4000) }).strict();

@Controller('api/license')
export class LicenseController {
  constructor(
    @Inject(PRISMA) private readonly db: PrismaClient,
    @Inject(CONFIG) private readonly cfg: AppConfig,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(LicenseService) private readonly licenses: LicenseService,
  ) {}

  @Get()
  @RequirePermission('license.manage', { allowReadOnly: true })
  async show() {
    this.licenses.forget();
    const s = await this.licenses.state();
    return {
      enforced: s.enforced,
      status: s.status,
      installationId: this.cfg.installationId,
      customer: s.license?.customer ?? null,
      licenseId: s.license?.licenseId ?? null,
      plan: s.license?.plan ?? null,
      maxBranches: s.license?.maxBranches ?? null,
      expiresAt: s.license?.expiresAt ?? null,
      lastCheckAt: s.lastCheckAt,
      lastCheckOkAt: s.lastCheckOkAt,
    };
  }

  @Post()
  @RequirePermission('license.manage', { allowReadOnly: true })
  @HttpCode(204)
  async load(@Body(new ZodPipe(LoadBody)) b: z.infer<typeof LoadBody>) {
    await this.licenses.load(b.license);
    const s = await this.licenses.state();
    await this.db.$transaction((tx) =>
      this.audit.record(tx, {
        companyId: companyId(),
        module: 'system',
        action: 'license.loaded',
        entityType: 'license',
        after: { licenseId: s.license?.licenseId, expiresAt: s.license?.expiresAt },
      }),
    );
  }
}
