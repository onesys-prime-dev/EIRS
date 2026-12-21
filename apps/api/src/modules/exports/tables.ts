/**
 * What a full export holds, table by table. Every company table is either exported here or named
 * in NOT_EXPORTED with the reason (a test checks), and secrets are left out column by column.
 */
import { decryptField, type KeyRing } from '@eirs/crypto';
import { Prisma, type PrismaClient } from '@eirs/db';

export interface TableSpec {
  /** Table name in the database, and the file name in the export. */
  name: string;
  /** Prisma model behind it, for the coverage test. */
  model: string;
  /** Which rows belong to the company. Fixed SQL; only values are passed in. */
  where: (companyId: string) => Prisma.Sql;
  /** Columns that are secrets or fingerprints of secrets. */
  omit?: readonly string[];
  /** Columns to leave out of the SELECT entirely (never read). */
  columns?: readonly string[];
  /** Ordering column: a unique one. */
  key?: 'id' | 'seq';
}

const own = (companyId: string) => Prisma.sql`company_id = ${companyId}`;
/** The company's own rows and the system defaults it uses. */
const ownOrDefault = (companyId: string) =>
  Prisma.sql`(company_id = ${companyId} OR company_id IS NULL)`;
const chain = (companyId: string) => Prisma.sql`company_key = ${companyId}`;

const table = (name: string, model: string, extra: Partial<TableSpec> = {}): TableSpec => ({
  name,
  model,
  where: own,
  ...extra,
});

export const TABLES: readonly TableSpec[] = [
  table('companies', 'Company', {
    where: (id) => Prisma.sql`id = ${id}`,
    omit: ['production_key'],
  }),
  table('branches', 'Branch'),
  table('document_series', 'DocumentSeries'),
  table('users', 'User', {
    where: (id) =>
      Prisma.sql`id IN (SELECT user_id FROM user_memberships WHERE company_id = ${id})`,
    // Named one by one: the rest of this table is how people sign in.
    columns: ['id', 'email', 'name', 'status', 'created_at', 'last_login_at'],
  }),
  table('user_memberships', 'UserMembership'),
  table('roles', 'Role', { where: () => Prisma.sql`1 = 1` }),
  table('support_grants', 'SupportGrant'),
  table('customers', 'Customer'),
  table('products', 'Product'),
  table('tax_rates', 'TaxRate', { where: ownOrDefault }),
  table('discount_rules', 'DiscountRule', { where: ownOrDefault }),
  table('invoice_drafts', 'InvoiceDraft'),
  table('invoice_draft_items', 'InvoiceDraftItem'),
  table('invoice_draft_claims', 'InvoiceDraftClaim'),
  table('invoices', 'Invoice'),
  table('invoice_items', 'InvoiceItem'),
  table('invoice_discount_claims', 'InvoiceDiscountClaim'),
  table('cancellations', 'Cancellation'),
  table('memos', 'Memo'),
  table('memo_items', 'MemoItem'),
  table('eis_documents', 'EisDocument'),
  table('transmission_batches', 'TransmissionBatch'),
  table('transmissions', 'Transmission'),
  table('alerts', 'Alert'),
  table('pending_changes', 'PendingChange', { omit: ['payload_enc'] }),
  table('document_files', 'DocumentFile', { omit: ['path'] }),
  table('api_clients', 'ApiClient', { omit: ['secret_hash'] }),
  table('webhooks', 'Webhook', { omit: ['secret_enc'] }),
  table('webhook_deliveries', 'WebhookDelivery'),
  table('import_jobs', 'ImportJob'),
  table('import_rows', 'ImportRow', { omit: ['data_enc'] }),
  table('audit_logs', 'AuditLog', { where: chain, key: 'seq' }),
  table('audit_anchors', 'AuditAnchor', { where: chain, omit: [] }),
];

/** Company tables deliberately not in the export. */
export const NOT_EXPORTED: Readonly<Record<string, string>> = {
  ExportJob: 'The list of exports themselves.',
  BirCredential:
    "The company's BIR keys and password: secrets, kept with BIR and the client, never in a package.",
  BirSession: "The company's current BIR login key, short-lived and secret: never in a package.",
  SystemStatus: 'The live Online / Offline light: no business record.',
};

/** Fingerprints that are part of the record: written as hex. Named one by one. */
export const HEX_COLUMNS: ReadonlySet<string> = new Set([
  'content_hash',
  'request_hash',
  'prev_hash',
  'row_hash',
  'signature',
  'sha256',
  'file_sha256',
  'request_sha256',
  'payload_sha256',
]);

/** Keyed search indexes of TINs: of no use to anyone but this installation. */
export const isSearchIndex = (column: string): boolean => column.endsWith('_bidx');

export type Value = string;
export type Row = Record<string, Value | null>;

function plain(value: unknown): Value | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'bigint' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (typeof value === 'string') return value;
  // Decimal keeps its own digits; JSON columns arrive as objects.
  if (value instanceof Prisma.Decimal) return value.toFixed();
  return JSON.stringify(value);
}

/**
 * One row as text: encrypted columns opened and named without "_enc", fingerprints as hex. A
 * binary column that is neither refuses the export, so a new secret cannot slip into it.
 */
export function exportRow(
  spec: TableSpec,
  raw: Record<string, unknown>,
  keys: KeyRing,
  companyId: string,
): Row {
  const out: Row = {};
  for (const [column, value] of Object.entries(raw)) {
    if (spec.omit?.includes(column) || isSearchIndex(column)) continue;
    if (column.endsWith('_enc')) {
      const name = column.slice(0, -4);
      out[name] = value
        ? decryptField(keys, Buffer.from(value as Uint8Array), {
            companyId,
            table: spec.name,
            column: name,
            rowId: String(raw.id),
          })
        : null;
    } else if (value instanceof Uint8Array) {
      if (!HEX_COLUMNS.has(column)) {
        throw new Error(`Export: no rule for the binary column ${spec.name}.${column}`);
      }
      out[column] = Buffer.from(value).toString('hex');
    } else {
      out[column] = plain(value);
    }
  }
  return out;
}

const PAGE = 500;
const ident = (name: string): Prisma.Sql => {
  if (!/^[a-z0-9_]+$/.test(name)) throw new Error(`Unsafe identifier ${name}`);
  return Prisma.raw(`\`${name}\``);
};

/** A table's rows for one company, a page at a time. */
export async function* tableRows(
  db: PrismaClient,
  spec: TableSpec,
  keys: KeyRing,
  companyId: string,
): AsyncGenerator<Row[]> {
  const key = spec.key ?? 'id';
  const select = spec.columns ? Prisma.join(spec.columns.map(ident)) : Prisma.raw('*');
  let after: string | bigint | null = null;
  for (;;) {
    const rows: Record<string, unknown>[] = await db.$queryRaw(Prisma.sql`
      SELECT ${select} FROM ${ident(spec.name)}
      WHERE ${spec.where(companyId)}
      ${after === null ? Prisma.empty : Prisma.sql`AND ${ident(key)} > ${after}`}
      ORDER BY ${ident(key)} LIMIT ${PAGE}`);
    if (rows.length === 0) return;
    yield rows.map((r) => exportRow(spec, r, keys, companyId));
    if (rows.length < PAGE) return;
    after = rows.at(-1)![key] as string | bigint;
  }
}
