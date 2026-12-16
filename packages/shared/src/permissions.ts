/**
 * Permission matrix (api-and-screens §1). The seed writes these into roles, permissions and
 * role_permissions; the API guard reads them from the database. Change both together, by migration.
 */
export const PERMISSIONS = {
  'company.view': 'View company, branches and number series',
  'company.manage': 'Change company, branches and number series',
  'user.view': 'View users',
  'user.manage': 'Invite users, change roles, deactivate',
  'customer.view': 'View customers',
  'customer.manage': 'Add and change customers',
  'product.view': 'View products and services',
  'product.manage': 'Add and change products and services',
  'tax.view': 'View VAT rate and discount rules',
  'tax.manage': 'Change VAT rate and discount rules',
  'invoice.view': 'View invoices',
  'invoice.create': 'Create invoice drafts',
  'invoice.issue': 'Issue invoices',
  'invoice.cancel': 'Cancel invoices not yet received by BIR',
  'invoice.replace_manual': 'Issue replacement e-invoices for manual outage invoices',
  'memo.issue': 'Issue credit memos (debit memos only if turned on)',
  'document.download': 'Download, print and email documents',
  'sales.view': 'View sales',
  'report.view': 'View BIR reports',
  'report.export': 'Export BIR reports',
  'audit.view': 'View the audit trail',
  'audit.verify': 'Verify the audit trail',
  'transmission.view': 'View BIR transmission status',
  'transmission.retry': 'Retry BIR transmission',
  'alert.acknowledge': 'Acknowledge alerts',
  'upload.create': 'Upload sales files',
  'bir.manage': 'Manage BIR keys and the certification/live switch',
  'apikey.manage': 'Manage API keys',
  'webhook.manage': 'Manage webhooks',
  'export.full': 'Full data export',
  'settings.manage': 'Change settings',
  'license.manage': 'Manage the license (Mode A)',
  'platform.companies': 'Onboard, suspend, set read-only and close companies',
  'platform.status': 'System health, queues and all alerts',
  'platform.backups': 'Backup reports and restore requests',
  'platform.support_grant.request': 'Request support access to a company',
  'platform.support_grant.approve': 'Approve support access (not their own)',
  'platform.version': 'View release records',
} as const;

export type Permission = keyof typeof PERMISSIONS;

/** Permissions limited to the user's branch when their membership has one. */
export const BRANCH_SCOPED: ReadonlySet<Permission> = new Set<Permission>([
  'invoice.view',
  'invoice.create',
  'invoice.issue',
  'document.download',
  'upload.create',
]);

/** Permissions whose actions need a fresh password + TOTP check (SEC-AU-7). */
export const STEP_UP: ReadonlySet<Permission> = new Set<Permission>([
  'bir.manage',
  'apikey.manage',
  'webhook.manage',
  'export.full',
]);

export type RoleScope = 'company' | 'platform';

export interface RoleDef {
  code: string;
  name: string;
  scope: RoleScope;
  permissions: readonly Permission[];
}

const P = (...p: Permission[]) => p;

export const ROLES: readonly RoleDef[] = [
  {
    code: 'client_admin',
    name: 'Client admin',
    scope: 'company',
    permissions: P(
      'company.view',
      'company.manage',
      'user.view',
      'user.manage',
      'customer.view',
      'customer.manage',
      'product.view',
      'product.manage',
      'tax.view',
      'tax.manage',
      'invoice.view',
      'invoice.create',
      'invoice.issue',
      'invoice.cancel',
      'invoice.replace_manual',
      'memo.issue',
      'document.download',
      'sales.view',
      'report.view',
      'report.export',
      'audit.view',
      'audit.verify',
      'transmission.view',
      'transmission.retry',
      'alert.acknowledge',
      'upload.create',
      'bir.manage',
      'apikey.manage',
      'webhook.manage',
      'export.full',
      'settings.manage',
      'license.manage',
    ),
  },
  {
    code: 'encoder',
    name: 'Encoder / cashier',
    scope: 'company',
    permissions: P(
      'customer.view',
      'customer.manage',
      'product.view',
      'product.manage',
      'invoice.view',
      'invoice.create',
      'invoice.issue',
      'document.download',
      'upload.create',
    ),
  },
  {
    code: 'accountant',
    name: 'Accountant',
    scope: 'company',
    permissions: P(
      'company.view',
      'customer.view',
      'product.view',
      'tax.view',
      'tax.manage',
      'invoice.view',
      'invoice.cancel',
      'invoice.replace_manual',
      'memo.issue',
      'document.download',
      'sales.view',
      'report.view',
      'report.export',
      'audit.view',
      'audit.verify',
      'transmission.view',
      'transmission.retry',
      'alert.acknowledge',
      'upload.create',
    ),
  },
  {
    code: 'auditor',
    name: 'Auditor',
    scope: 'company',
    permissions: P(
      'company.view',
      'user.view',
      'customer.view',
      'product.view',
      'tax.view',
      'invoice.view',
      'document.download',
      'sales.view',
      'report.view',
      'report.export',
      'audit.view',
      'audit.verify',
      'transmission.view',
    ),
  },
  {
    code: 'esp_admin',
    name: 'ESP admin',
    scope: 'platform',
    permissions: P(
      'platform.companies',
      'platform.status',
      'platform.backups',
      'platform.support_grant.request',
      'platform.support_grant.approve',
      'platform.version',
    ),
  },
  {
    code: 'esp_support',
    name: 'ESP support',
    scope: 'platform',
    permissions: P('platform.status', 'platform.support_grant.request', 'platform.version'),
  },
];

/** Allowed actions an API key can be given (api-and-screens §1). */
export const API_CLIENT_ACTIONS = [
  'invoice.issue',
  'invoice.read',
  'invoice.pdf',
  'invoice.cancel',
  'memo.issue',
  'product.read',
] as const;
export type ApiClientAction = (typeof API_CLIENT_ACTIONS)[number];
