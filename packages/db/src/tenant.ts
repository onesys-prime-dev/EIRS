/**
 * Company filter (SEC-AZ-3; system-design §3.2). Every query through a tenant client on a
 * company-scoped model gets `company_id = <company>` added, and the company can never be changed
 * or chosen by the caller. The company comes from the session or API key, never from the request.
 *
 * Add every new business table to SCOPED_MODELS in the migration's pull request.
 */
import type { PrismaClient } from './generated/client.js';

/** Models with a company_id column (data-model "co"). */
export const SCOPED_MODELS: ReadonlySet<string> = new Set([
  'Branch',
  'DocumentSeries',
  'UserMembership',
  'SupportGrant',
  'Customer',
  'Product',
  'InvoiceDraft',
  'InvoiceDraftItem',
  'InvoiceDraftClaim',
  'Invoice',
  'InvoiceItem',
  'InvoiceDiscountClaim',
  'Cancellation',
  'EisDocument',
  'DocumentFile',
  'Memo',
  'MemoItem',
  'ApiClient',
  'Webhook',
  'WebhookDelivery',
  'ImportJob',
  'ImportRow',
  'ExportJob',
  'BirCredential',
  'BirSession',
  'TransmissionBatch',
  'Transmission',
  'SystemStatus',
  'Alert',
  'PendingChange',
  // Read-only through tenant clients; written by appendAudit() with raw SQL.
  'AuditLog',
]);

/**
 * Models with system default rows (company_id NULL) that every company may read but only the
 * seed writes. A company reads its own rows and the defaults, and writes only its own.
 */
export const SHARED_DEFAULT_MODELS: ReadonlySet<string> = new Set(['TaxRate', 'DiscountRule']);

/**
 * Relations that would reach rows of other companies from an unscoped model.
 * Reading them through a tenant client is refused; query the scoped model instead.
 */
const CROSS_COMPANY_RELATIONS: Readonly<Record<string, readonly string[]>> = {
  User: ['memberships'],
  Role: ['memberships'],
  Company: ['sandboxes', 'sandboxParent'],
};

export class TenantViolation extends Error {
  constructor(message: string) {
    super(`Company filter: ${message}`);
    this.name = 'TenantViolation';
  }
}

type Args = Record<string, unknown>;

const READ_MANY = new Set([
  'findMany',
  'findFirst',
  'findFirstOrThrow',
  'count',
  'aggregate',
  'groupBy',
]);
const WRITE_MANY = new Set(['updateMany', 'updateManyAndReturn', 'deleteMany']);
const UNIQUE = new Set(['findUnique', 'findUniqueOrThrow', 'update', 'delete']);
const CREATE_MANY = new Set(['createMany', 'createManyAndReturn']);

function isObj(v: unknown): v is Args {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function checkNoCompanyChange(data: unknown, companyId: string, model: string): void {
  if (!isObj(data)) return;
  if ('company' in data)
    throw new TenantViolation(`${model}: set companyId, not the company relation`);
  if ('companyId' in data && data.companyId !== companyId) {
    throw new TenantViolation(`${model}: companyId cannot be set to another company`);
  }
}

function checkWhere(where: unknown, companyId: string, model: string): Args {
  const w = isObj(where) ? where : {};
  if ('companyId' in w && w.companyId !== companyId) {
    throw new TenantViolation(`${model}: query names another company`);
  }
  return w;
}

function checkRelations(model: string, args: Args): void {
  const banned = CROSS_COMPANY_RELATIONS[model];
  if (!banned) return;
  for (const key of ['include', 'select'] as const) {
    const sel = args[key];
    if (isObj(sel)) {
      for (const rel of banned) {
        if (sel[rel])
          throw new TenantViolation(`${model}.${rel} crosses companies; query it directly`);
      }
    }
  }
}

/** Rewrites one operation's arguments for the company. Exported for unit tests. */
export function scopeArgs(
  model: string,
  operation: string,
  rawArgs: unknown,
  companyId: string,
): Args {
  const args: Args = isObj(rawArgs) ? { ...rawArgs } : {};
  checkRelations(model, args);

  if (model === 'Company') {
    if (
      operation.startsWith('create') ||
      operation.startsWith('delete') ||
      operation === 'upsert'
    ) {
      throw new TenantViolation(`Company.${operation} is not allowed for a company user`);
    }
    if ('data' in args) checkNoCompanyChange(args.data, companyId, model);
    const w = isObj(args.where) ? args.where : {};
    if ('id' in w && w.id !== companyId) throw new TenantViolation('query names another company');
    args.where = UNIQUE.has(operation) ? { ...w, id: companyId } : { AND: [w, { id: companyId }] };
    return args;
  }

  if (
    SHARED_DEFAULT_MODELS.has(model) &&
    (READ_MANY.has(operation) || operation.startsWith('findUnique'))
  ) {
    // Asking for the defaults only (companyId null) is allowed on reads.
    const raw = isObj(args.where) ? args.where : {};
    const w = raw.companyId === null ? raw : checkWhere(raw, companyId, model);
    const own = { OR: [{ companyId }, { companyId: null }] };
    // Added under AND so a caller's own OR can never replace the company condition.
    const extra: unknown[] = Array.isArray(w.AND)
      ? (w.AND as unknown[])
      : w.AND === undefined
        ? []
        : [w.AND];
    args.where = operation.startsWith('findUnique')
      ? { ...w, AND: [...extra, own] }
      : { AND: [w, own] };
    return args;
  }
  // Writes to shared-default models are scoped like any company model (never the NULL rows).
  if (!SCOPED_MODELS.has(model) && !SHARED_DEFAULT_MODELS.has(model)) return args;

  if (operation === 'create') {
    checkNoCompanyChange(args.data, companyId, model);
    args.data = { ...(args.data as Args), companyId };
  } else if (CREATE_MANY.has(operation)) {
    const rows = Array.isArray(args.data) ? args.data : [args.data];
    args.data = rows.map((r) => {
      checkNoCompanyChange(r, companyId, model);
      return { ...(r as Args), companyId };
    });
  } else if (operation === 'upsert') {
    const w = checkWhere(args.where, companyId, model);
    checkNoCompanyChange(args.create, companyId, model);
    checkNoCompanyChange(args.update, companyId, model);
    args.where = { ...w, companyId };
    args.create = { ...(args.create as Args), companyId };
  } else if (UNIQUE.has(operation)) {
    const w = checkWhere(args.where, companyId, model);
    if ('data' in args) checkNoCompanyChange(args.data, companyId, model);
    args.where = { ...w, companyId };
  } else if (READ_MANY.has(operation) || WRITE_MANY.has(operation)) {
    const w = checkWhere(args.where, companyId, model);
    if ('data' in args) checkNoCompanyChange(args.data, companyId, model);
    args.where = { AND: [w, { companyId }] };
  } else {
    throw new TenantViolation(`${model}.${operation} is not supported through the company filter`);
  }
  return args;
}

/** A client that can only see and change one company's rows. */
export function tenantClient(base: PrismaClient, companyId: string) {
  if (!companyId) throw new TenantViolation('no company');
  return base.$extends({
    name: 'company-filter',
    query: {
      $allModels: {
        $allOperations({ model, operation, args, query }) {
          return query(scopeArgs(model, operation, args, companyId));
        },
      },
    },
  });
}

export type TenantClient = ReturnType<typeof tenantClient>;
