/**
 * Builds the export ZIP as a stream (system-design §11.1): CSV and JSON per table, a field
 * dictionary, a PDF of every issued document, yearly reports, the audit trail with its hashes,
 * and a manifest with the SHA-256 of every file. Nothing is written to disk here.
 */
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { ZipFile } from 'yazl';
import { Prisma, tenantClient, type PrismaClient } from '@eirs/db';
import { renderReportPdf, renderReportXlsx, safeText } from '@eirs/documents';
import type { AppConfig } from '../../config.js';
import type { DocumentsService } from '../invoices/documents.service.js';
import { buildReport } from '../reports/build.js';
import { REPORTS } from '../reports/definitions.js';
import { manilaStart, manilaEnd } from '../../common/dates.js';
import { isSearchIndex, TABLES, tableRows, type Row } from './tables.js';

export interface PackageInput {
  db: PrismaClient;
  cfg: AppConfig;
  documents: DocumentsService;
  companyId: string;
  requestedBy: string;
}

interface Entry {
  path: string;
  bytes: number;
  sha256: string;
}

const README = `EIRS data export
================

data/        One CSV and one JSON file for each table. field-dictionary.csv lists every column.
             Encrypted values (TINs, discount ID numbers and names) are written in the clear here.
documents/   A copy of every issued invoice and credit memo, marked REPRINT or CANCELLED.
reports/     Sales and discount reports for each year, as XLSX and, when short enough, PDF.
manifest.json  Every file with its size and SHA-256, and the number of rows of each table.

Checking the audit trail (data/audit_logs.*)
--------------------------------------------
Rows are in order of "seq", starting at 1. For each row:
  row_hash = SHA-256( prev_hash bytes, then the canonical JSON of the row )
The first prev_hash is 32 zero bytes; after that it is the row_hash of the row before.
Canonical JSON has its keys sorted and no spaces, with these fields:
  companyKey, seq (text), occurredAt (ISO time), actorType, actorId, actorName, roleCode,
  supportGrantId, ip, userAgent, requestId, module, action, entityType, entityId, before, after
(before and after are the columns before_json and after_json). audit_anchors holds the signed
chain heads; the public key to check them is with your installation's administrator.

Keep this package safe: it contains personal data, some of it sensitive.
`;

/** RFC 4180, with text a spreadsheet would read as a formula made harmless (SEC-IN-3). */
function csvLine(values: readonly (string | null)[]): string {
  return `${values
    .map((v) => {
      if (v === null) return '';
      // A plain negative number is not a formula.
      const text = /^-?[\d.]+$/.test(v) ? v : safeText(v);
      return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
    })
    .join(',')}\r\n`;
}

const fileName = (s: string) => s.replace(/[^\w.-]/g, '_');

export function buildPackage(input: PackageInput): {
  stream: Readable;
  /** Resolves with what went into the manifest, once the stream has ended. */
  done: Promise<{ problems: string[] }>;
} {
  const { db, cfg, documents, companyId, requestedBy } = input;
  const tdb = tenantClient(db, companyId);
  const zip = new ZipFile();
  const entries: Entry[] = [];
  const counts: Record<string, number> = {};
  const problems: string[] = [];
  const out = zip.outputStream as Readable;
  // A file that cannot be read ends the whole package: a partial export must not look complete.
  (zip as unknown as NodeJS.EventEmitter).on('error', (e: Error) => out.destroy(e));

  /** Queues a file; its content is made when the ZIP gets to it. */
  const add = (path: string, content: () => AsyncIterable<Buffer>) => {
    zip.addReadStreamLazy(path, (ready) => {
      const hash = createHash('sha256');
      let bytes = 0;
      const source = Readable.from(
        (async function* () {
          for await (const chunk of content()) {
            hash.update(chunk);
            bytes += chunk.length;
            yield chunk;
          }
          entries.push({ path, bytes, sha256: hash.digest('hex') });
        })(),
        { objectMode: false },
      );
      source.on('error', (e) => out.destroy(e));
      ready(null, source);
    });
  };
  const addText = (path: string, text: () => string) =>
    add(path, async function* () {
      yield Buffer.from(await Promise.resolve(text()), 'utf8');
    });

  const rows = (name: string) =>
    tableRows(
      db,
      TABLES.find((t) => t.name === name)!,
      cfg.fieldKeys,
      companyId,
    );

  const addTables = () => {
    for (const spec of TABLES) {
      const columns: string[] = [];
      add(`data/${spec.name}.csv`, async function* () {
        let n = 0;
        for await (const page of rows(spec.name)) {
          if (n === 0) {
            columns.push(...Object.keys(page[0]!));
            yield Buffer.from(`\uFEFF${csvLine(columns)}`);
          }
          n += page.length;
          yield Buffer.from(page.map((r) => csvLine(columns.map((c) => r[c] ?? null))).join(''));
        }
        counts[spec.name] = n;
      });
      add(`data/${spec.name}.json`, async function* () {
        let first = true;
        yield Buffer.from('[');
        for await (const page of rows(spec.name)) {
          const body = page.map((r: Row) => JSON.stringify(r)).join(',\n');
          yield Buffer.from(`${first ? '\n' : ',\n'}${body}`);
          first = false;
        }
        yield Buffer.from('\n]\n');
      });
    }
    add('data/field-dictionary.csv', async function* () {
      yield Buffer.from(`\uFEFF${csvLine(['table', 'column', 'type', 'can_be_empty'])}`);
      for (const spec of TABLES) {
        const columns = await db.$queryRaw<
          { name: string; type: string; nullable: string }[]
        >(Prisma.sql`SELECT column_name AS name, column_type AS type, is_nullable AS nullable
            FROM information_schema.columns
            WHERE table_schema = DATABASE() AND table_name = ${spec.name}
            ORDER BY ordinal_position`);
        for (const c of columns) {
          const column = String(c.name);
          if (spec.omit?.includes(column) || isSearchIndex(column)) continue;
          if (spec.columns && !spec.columns.includes(column)) continue;
          const opened = column.endsWith('_enc');
          yield Buffer.from(
            csvLine([
              spec.name,
              opened ? column.slice(0, -4) : column,
              opened ? 'text (stored encrypted)' : String(c.type),
              String(c.nullable).toLowerCase(),
            ]),
          );
        }
      }
    });
  };

  const addDocuments = async () => {
    const branches = new Map((await tdb.branch.findMany()).map((b) => [b.id, b.branchCode]));
    const actor = { companyId, userId: requestedBy, branchLimit: null };
    const [invoices, memos] = await Promise.all([
      tdb.invoice.findMany({
        select: { id: true, serialNo: true, branchId: true },
        orderBy: { issuedAt: 'asc' },
      }),
      tdb.memo.findMany({
        select: { id: true, serialNo: true, branchId: true },
        orderBy: { issuedAt: 'asc' },
      }),
    ]);
    const one = (kind: 'invoices' | 'memos', d: (typeof invoices)[number]) => {
      const path = `documents/${kind}/${branches.get(d.branchId) ?? 'branch'}/${fileName(d.serialNo)}.pdf`;
      add(path, async function* () {
        try {
          const file =
            kind === 'invoices'
              ? documents.invoiceFile(actor, await documents.load(tdb, actor, d.id))
              : documents.memoFile(actor, await documents.loadMemo(tdb, actor, d.id));
          yield await file.draw({ reprint: true, cancelled: file.cancelled });
        } catch (e) {
          // A record that no longer matches what was issued is never printed; say which.
          problems.push(`${path}: ${e instanceof Error ? e.message : String(e)}`);
          yield Buffer.alloc(0);
        }
      });
    };
    for (const d of invoices) one('invoices', d);
    for (const d of memos) one('memos', d);
  };

  const addReports = async () => {
    const range = await db.$queryRaw<{ first: Date | null; last: Date | null }[]>`
      SELECT MIN(sale_at) AS first, MAX(issued_at) AS last FROM invoices
      WHERE company_id = ${companyId}`;
    const { first, last } = range[0] ?? {};
    if (!first || !last) return;
    const user = await db.user.findUnique({ where: { id: requestedBy }, select: { name: true } });
    const source = {
      db: tdb,
      base: db,
      companyId,
      keys: cfg.fieldKeys,
      generatedBy: user?.name ?? 'EIRS',
      software: { name: cfg.softwareName, version: cfg.softwareVersion, release: cfg.release },
    };
    // Credit memos can be dated after the last invoice, so the current year is included.
    for (let year = first.getUTCFullYear(); year <= new Date().getUTCFullYear(); year++) {
      const period = { from: `${year}-01-01`, to: `${year}-12-31` };
      const params = {
        ...period,
        start: manilaStart(period.from),
        end: manilaEnd(period.to),
        branchId: null,
        period: 'month' as const,
      };
      for (const id of [
        'sales-summary',
        'sales-book',
        'sc-sales',
        'pwd-sales',
        'nac-sales',
        'sp-sales',
        'cancelled',
        'memos',
      ]) {
        const data = await buildReport(source, REPORTS[id]!, params, 1_000_000);
        if (data.rows.length === 0) continue;
        add(`reports/${year}/${id}.xlsx`, async function* () {
          yield await Promise.resolve(renderReportXlsx(data));
        });
        if (data.rows.length <= 5000) {
          add(`reports/${year}/${id}.pdf`, async function* () {
            yield (await renderReportPdf(data)).pdf;
          });
        }
      }
    }
  };

  const done = (async () => {
    addText('README.txt', () => README);
    addTables();
    await addDocuments();
    await addReports();
    // Last, so that it can name everything before it.
    addText('manifest.json', () =>
      JSON.stringify(
        {
          companyId,
          createdAt: new Date().toISOString(),
          software: { name: cfg.softwareName, version: cfg.softwareVersion, release: cfg.release },
          counts,
          problems,
          files: entries,
        },
        null,
        2,
      ),
    );
    zip.end();
    return { problems };
  })();
  done.catch((e: unknown) => out.destroy(e instanceof Error ? e : new Error(String(e))));
  return { stream: out, done };
}
