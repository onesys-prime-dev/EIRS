import { Module, type DynamicModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import type { PrismaClient } from '@eirs/db';
import { MemoService } from './modules/memos/memo.service.js';
import { MemosController } from './modules/memos/memos.controller.js';
import { ReplacementsController } from './modules/invoices/replacements.controller.js';
import { SalesController } from './modules/sales/sales.controller.js';
import { CONFIG, MAILER, PRISMA, type AppConfig } from './config.js';
import { AccessService } from './common/access.service.js';
import { ApiKeyService } from './common/api-key.service.js';
import { AuditService } from './common/audit.service.js';
import { AuthGuard } from './common/auth.guard.js';
import { ErrorsFilter } from './common/errors.filter.js';
import type { Mailer } from './common/mailer.js';
import { TenantDb } from './common/tenant-db.js';
import { AuditController } from './modules/audit/audit.controller.js';
import { AuthController } from './modules/auth/auth.controller.js';
import { AuthService } from './modules/auth/auth.service.js';
import { PasskeysService } from './modules/auth/passkeys.service.js';
import { ClientApiController } from './modules/client-api/client-api.controller.js';
import { PosSalesService } from './modules/client-api/pos-sales.service.js';
import { ApiClientsController } from './modules/integration/api-clients.controller.js';
import { SandboxController } from './modules/integration/sandbox.controller.js';
import { WebhooksController } from './modules/integration/webhooks.controller.js';
import { SessionsService } from './modules/auth/sessions.service.js';
import { CompanyController } from './modules/company/company.controller.js';
import { DocumentsService } from './modules/invoices/documents.service.js';
import { DraftsController } from './modules/invoices/drafts.controller.js';
import { DraftsService } from './modules/invoices/drafts.service.js';
import { InvoiceService } from './modules/invoices/invoice.service.js';
import { InvoicesController } from './modules/invoices/invoices.controller.js';
import { MeController } from './modules/me/me.controller.js';
import { SystemController } from './modules/system/system.controller.js';
import { CustomersController } from './modules/customers/customers.controller.js';
import { ProductsController } from './modules/products/products.controller.js';
import { DashboardController } from './modules/reports/dashboard.controller.js';
import { ReportsController } from './modules/reports/reports.controller.js';
import { TaxController } from './modules/tax/tax.controller.js';
import { RolesController } from './modules/users/roles.controller.js';
import { UsersController } from './modules/users/users.controller.js';
import { ImportRunner } from './modules/uploads/import-runner.service.js';
import { UploadsController } from './modules/uploads/uploads.controller.js';
import { ExportController } from './modules/exports/export.controller.js';
import { ExportService } from './modules/exports/export.service.js';
import { BirCallbackController } from './modules/bir/bir-callback.controller.js';
import { BirCallbackService } from './modules/bir/bir-callback.service.js';
import { BirController } from './modules/bir/bir.controller.js';
import { BirSettingsService } from './modules/bir/bir-settings.service.js';
import { ApprovalsController } from './modules/approvals/approvals.controller.js';
import { ApprovalsService } from './modules/approvals/approvals.service.js';
import { PlatformController } from './modules/platform/platform.controller.js';
import { PlatformService } from './modules/platform/platform.service.js';
import { LicenseController } from './modules/system/license.controller.js';
import { LicenseService } from './common/license.service.js';

/** Every controller of the screens' API and the client API. The route test walks this list. */
export const CONTROLLERS = [
  SystemController,
  AuthController,
  MeController,
  CompanyController,
  UsersController,
  RolesController,
  AuditController,
  CustomersController,
  ProductsController,
  TaxController,
  DraftsController,
  InvoicesController,
  ReplacementsController,
  MemosController,
  SalesController,
  ReportsController,
  DashboardController,
  ApiClientsController,
  SandboxController,
  WebhooksController,
  UploadsController,
  ExportController,
  LicenseController,
  BirController,
  BirCallbackController,
  ApprovalsController,
  PlatformController,
  ClientApiController,
];

@Module({})
export class AppModule {
  static register(deps: {
    config: AppConfig;
    prisma: PrismaClient;
    mailer: Mailer;
  }): DynamicModule {
    return {
      module: AppModule,
      controllers: CONTROLLERS,
      providers: [
        { provide: CONFIG, useValue: deps.config },
        { provide: PRISMA, useValue: deps.prisma },
        { provide: MAILER, useValue: deps.mailer },
        SessionsService,
        AccessService,
        ApiKeyService,
        AuditService,
        TenantDb,
        AuthService,
        PasskeysService,
        DraftsService,
        InvoiceService,
        DocumentsService,
        MemoService,
        BirSettingsService,
        BirCallbackService,
        ApprovalsService,
        PlatformService,
        PosSalesService,
        ImportRunner,
        ExportService,
        LicenseService,
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_FILTER, useClass: ErrorsFilter },
      ],
    };
  }
}
