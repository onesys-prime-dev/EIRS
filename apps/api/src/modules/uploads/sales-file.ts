/**
 * The columns of an uploaded sales file and how its rows become sales (system-design §10.4).
 * Rows with the same pos_reference are one invoice, one row for each item.
 */
import { z } from 'zod';
import { SheetError, type Sheet, type SheetCell } from '@eirs/documents';
import { manilaDate } from '@eirs/shared';
import { SaleBody, type Sale } from '../client-api/schema.js';

export const COLUMNS = [
  'pos_reference',
  'sale_date',
  'product_code',
  'qty',
  'unit_price',
  'line_discount',
  'buyer_name',
  'buyer_address',
  'buyer_tin',
  'expected_total',
] as const;
export type Column = (typeof COLUMNS)[number];
export type RowValues = Partial<Record<Column, string>>;

const REQUIRED: readonly Column[] = ['pos_reference', 'product_code', 'qty'];
/** Said once for an invoice; the other rows may leave them empty. */
const PER_INVOICE = [
  'sale_date',
  'buyer_name',
  'buyer_address',
  'buyer_tin',
  'expected_total',
] as const;

/** A file's totals are optional: a POS that has them may send them to be checked. */
const UploadSale = SaleBody.extend({
  expectedTotals: SaleBody.shape.expectedTotals.partial(),
});
export type UploadedSale = Omit<Sale, 'expectedTotals'> & {
  expectedTotals: Partial<Sale['expectedTotals']>;
};

export interface FileRow {
  no: number;
  values: RowValues;
  /** Why this row cannot be used, found while reading it. */
  problem?: string;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** Seconds are optional; anything odd after the minutes is refused as an invalid date. */
const DATE_TIME = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}[\d:]{0,3})$/;
const WithZone = z.iso.datetime({ offset: true });
const MANILA_MS = 8 * 3600_000;

/**
 * The sale's time as written in a file, in Philippine time: a date, a date and time, or a
 * spreadsheet's own date. Null when it cannot be read without guessing (12/1 or 1/12?).
 */
export function saleTime(cell: SheetCell, date1904: boolean): string | null {
  let value = cell.text;
  if (cell.numeric) {
    const days = Number(value);
    if (!Number.isFinite(days) || days < 1 || days > 80_000) return null;
    const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
    const wall = new Date(epoch + Math.round(days * 86_400) * 1000);
    value = wall.toISOString().slice(0, 19).replace('T', ' ');
  }
  const parts = DATE.test(value) ? [value, value, '00:00:00'] : DATE_TIME.exec(value);
  if (parts) {
    const [, date = '', time = ''] = parts;
    const at = new Date(`${date}T${time.length === 5 ? `${time}:00` : time}+08:00`);
    // Refuses dates that do not exist, such as 30 February.
    if (Number.isNaN(at.getTime()) || manilaDate(at) !== date) return null;
    return new Date(at.getTime() + MANILA_MS).toISOString().replace('.000Z', '+08:00');
  }
  return WithZone.safeParse(value).success ? value : null;
}

/** The heading row decides what each column holds. */
export function readRows(sheet: Sheet): FileRow[] {
  const [heading, ...body] = sheet.rows;
  if (!heading) throw new SheetError('The file is empty.');
  const columns = heading.cells.map((c) => {
    const name = c.text.toLowerCase().replace(/[\s-]+/g, '_');
    if (name === '') return null;
    const known = name === 'sold_at' ? 'sale_date' : COLUMNS.find((x) => x === name);
    if (!known) {
      throw new SheetError(
        `Unknown column "${c.text.slice(0, 40)}". The columns are: ${COLUMNS.join(', ')}.`,
      );
    }
    return known;
  });
  const used = columns.filter((c) => c !== null);
  if (new Set(used).size !== used.length) throw new SheetError('A column is there twice.');
  const missing = REQUIRED.filter((c) => !used.includes(c));
  if (missing.length) throw new SheetError(`Missing column: ${missing.join(', ')}.`);
  if (body.length === 0) throw new SheetError('The file has a heading row but no sales.');

  return body.map((row) => {
    const values: RowValues = {};
    let problem: string | undefined;
    for (const [i, cell] of row.cells.entries()) {
      const column = columns[i];
      if (!cell.text) continue;
      if (!column) {
        problem = 'There is a value in a column without a heading.';
        continue;
      }
      if (column === 'sale_date') {
        const at = saleTime(cell, sheet.date1904);
        if (at) values.sale_date = at;
        else problem = 'sale_date: write the date as 2026-12-16 or 2026-12-16 14:30.';
        continue;
      }
      values[column] = cell.text;
    }
    return { no: row.no, values, ...(problem && { problem }) };
  });
}

/** The API's field names, as the file's column headings. */
const COLUMN_OF: Record<string, Column> = {
  posReference: 'pos_reference',
  soldAt: 'sale_date',
  productCode: 'product_code',
  qty: 'qty',
  unitPrice: 'unit_price',
  lineDiscount: 'line_discount',
  name: 'buyer_name',
  address: 'buyer_address',
  tin: 'buyer_tin',
  totalAmountDue: 'expected_total',
};

/** One invoice from its rows, or what is wrong with it. */
export function buildSale(rows: readonly RowValues[]): UploadedSale | { problem: string } {
  const shared: RowValues = {};
  for (const column of PER_INVOICE) {
    const given = new Set(rows.map((r) => r[column]).filter(Boolean));
    if (given.size > 1) return { problem: `${column} differs between the rows of this invoice.` };
    const [value] = given;
    if (value) shared[column] = value;
  }
  const customer = {
    ...(shared.buyer_name && { name: shared.buyer_name }),
    ...(shared.buyer_address && { address: shared.buyer_address }),
    ...(shared.buyer_tin && { tin: shared.buyer_tin }),
  };
  const parsed = UploadSale.safeParse({
    posReference: rows[0]?.pos_reference ?? '',
    ...(shared.sale_date && { soldAt: shared.sale_date }),
    ...(Object.keys(customer).length && { customer }),
    lines: rows.map((r) => ({
      productCode: r.product_code ?? '',
      qty: r.qty ?? '',
      ...(r.unit_price && { unitPrice: r.unit_price }),
      ...(r.line_discount && { lineDiscount: r.line_discount }),
    })),
    expectedTotals: {
      ...(shared.expected_total && { totalAmountDue: shared.expected_total }),
    },
  });
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    const field = String(issue.path.at(-1) ?? '');
    return { problem: `${COLUMN_OF[field] ?? issue.path.join('.')}: ${issue.message}` };
  }
  return parsed.data;
}
