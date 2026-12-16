/**
 * Reads an uploaded sales file, .xlsx or .csv, as rows of text (SEC-IN-2). The file is not
 * trusted: it is recognised by its content, unzipping is bounded, formulas and macros are
 * refused and nothing in it is executed or fetched.
 */
import { inflateRawSync } from 'node:zlib';
import { parse as parseCsv } from 'csv-parse/sync';
import { SaxesParser } from 'saxes';
import { Dec } from '@eirs/shared';

/** A problem with the file, in words the person who uploaded it can act on. */
export class SheetError extends Error {}

export interface SheetCell {
  text: string;
  /** Stored as a number by the spreadsheet (a date is one too). */
  numeric: boolean;
}
export interface SheetRow {
  /** The row's number in the file, as the user sees it. */
  no: number;
  cells: SheetCell[];
}
export interface Sheet {
  rows: SheetRow[];
  /** Excel's older Mac date system. */
  date1904: boolean;
}

export interface SheetLimits {
  /** Rows with anything in them, the heading row included. */
  maxRows: number;
  maxColumns: number;
  maxCellLength: number;
}

const MAX_ENTRIES = 100;
const MAX_UNZIPPED = 60 * 1024 * 1024;
const MAX_STRINGS = 200_000;
const DEADLINE_MS = 20_000;

export function readSheet(bytes: Buffer, limits: SheetLimits): Sheet {
  if (bytes.length === 0) throw new SheetError('The file is empty.');
  if (bytes.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]))) {
    throw new SheetError(
      'Old Excel files (.xls) and password-protected files are not accepted. Save as .xlsx or .csv.',
    );
  }
  if (bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) {
    return readXlsx(bytes, limits);
  }
  return readCsv(bytes, limits);
}

const tooManyRows = (max: number) => new SheetError(`The file has more than ${max - 1} rows.`);

function checkCell(text: string, limits: SheetLimits, row: number): string {
  if (text.length > limits.maxCellLength) {
    throw new SheetError(`Row ${row}: a value is longer than ${limits.maxCellLength} characters.`);
  }
  return text;
}

function readCsv(bytes: Buffer, limits: SheetLimits): Sheet {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new SheetError('This is not an .xlsx file or a UTF-8 .csv file.');
  }
  if (text.includes('\u0000')) throw new SheetError('This is not an .xlsx or .csv file.');
  let records: string[][];
  try {
    records = parseCsv(text, {
      bom: true,
      relax_column_count: true,
      max_record_size: 20_000,
      // One more than allowed, to notice there are too many; blank lines are counted apart.
      to: limits.maxRows * 2,
    });
  } catch (e) {
    throw new SheetError(`The CSV file cannot be read: ${e instanceof Error ? e.message : ''}`);
  }
  const rows: SheetRow[] = [];
  for (const [i, record] of records.entries()) {
    if (record.every((v) => v.trim() === '')) continue;
    if (rows.length >= limits.maxRows) throw tooManyRows(limits.maxRows);
    if (record.length > limits.maxColumns) throw new SheetError('The file has too many columns.');
    rows.push({
      no: i + 1,
      cells: record.map((v) => ({ text: checkCell(v.trim(), limits, i + 1), numeric: false })),
    });
  }
  return { rows, date1904: false };
}

/** The parts of the zip file, unpacked on request and within a total budget. */
function openZip(bytes: Buffer): (name: string) => string | null {
  const damaged = () => new SheetError('The .xlsx file is damaged.');
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i--) {
    if (bytes.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw damaged();
  const count = bytes.readUInt16LE(end + 10);
  if (count > MAX_ENTRIES) throw new SheetError('The .xlsx file holds too many parts.');
  let at = bytes.readUInt32LE(end + 16);
  const entries = new Map<string, { method: number; size: number; offset: number }>();
  for (let i = 0; i < count; i++) {
    if (at + 46 > bytes.length || bytes.readUInt32LE(at) !== 0x02014b50) throw damaged();
    const flags = bytes.readUInt16LE(at + 8);
    const method = bytes.readUInt16LE(at + 10);
    const size = bytes.readUInt32LE(at + 20);
    const offset = bytes.readUInt32LE(at + 42);
    const nameLength = bytes.readUInt16LE(at + 28);
    const name = bytes.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    if (flags & 1) throw new SheetError('Password-protected files are not accepted.');
    if (size === 0xffffffff || offset === 0xffffffff) throw damaged();
    if (/vbaProject/i.test(name)) throw new SheetError('Files with macros are not accepted.');
    entries.set(name, { method, size, offset });
    at += 46 + nameLength + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
  }

  let budget = MAX_UNZIPPED;
  return (name) => {
    const entry = entries.get(name);
    if (!entry) return null;
    const { offset, size, method } = entry;
    if (offset + 30 > bytes.length || bytes.readUInt32LE(offset) !== 0x04034b50) throw damaged();
    const start = offset + 30 + bytes.readUInt16LE(offset + 26) + bytes.readUInt16LE(offset + 28);
    const packed = bytes.subarray(start, start + size);
    let data: Buffer;
    try {
      if (method === 0) data = packed;
      else if (method === 8) data = inflateRawSync(packed, { maxOutputLength: budget });
      else throw damaged();
    } catch {
      throw new SheetError('The .xlsx file is damaged or too large when opened.');
    }
    budget -= data.length;
    if (budget <= 0) throw new SheetError('The .xlsx file is too large when opened.');
    return data.toString('utf8');
  };
}

interface XmlHandlers {
  open(name: string, attributes: Record<string, string>): void;
  text?(text: string): void;
  close?(name: string): void;
}

/** Element names without their namespace prefix. */
const local = (name: string) => name.slice(name.indexOf(':') + 1);

function walkXml(xml: string, deadline: number, handlers: XmlHandlers): void {
  // Entities are not expanded without a document type, and a real workbook never has one.
  const parser = new SaxesParser();
  let tags = 0;
  parser.on('doctype', () => {
    throw new SheetError('The .xlsx file is not a normal workbook.');
  });
  parser.on('opentag', (tag) => {
    if (++tags % 5000 === 0 && Date.now() > deadline) {
      throw new SheetError('The file takes too long to read. Split it into smaller files.');
    }
    handlers.open(local(tag.name), tag.attributes);
  });
  parser.on('text', (t) => handlers.text?.(t));
  parser.on('cdata', (t) => handlers.text?.(t));
  parser.on('closetag', (tag) => handlers.close?.(local(tag.name)));
  try {
    parser.write(xml).close();
  } catch (e) {
    if (e instanceof SheetError) throw e;
    throw new SheetError('The .xlsx file is damaged.');
  }
}

const MANTISSA = /^-?[\d.]+$/;
const EXPONENT = /^[+-]?\d+$/;

/** Excel keeps 15 significant digits; the rest is binary noise (33.350000000000001). */
function clean(v: string): string {
  const [mantissa = '', exponent, ...rest] = v.split(/[eE]/);
  const number =
    rest.length === 0 &&
    MANTISSA.test(mantissa) &&
    mantissa.split('.').length <= 2 &&
    (exponent === undefined || EXPONENT.test(exponent));
  return number ? new Dec(v).toSignificantDigits(15).toString() : v;
}

/** "B12" → 1. */
function columnIndex(ref: string): number {
  let n = 0;
  for (const ch of ref) {
    const code = ch.charCodeAt(0) - 64;
    if (code < 1 || code > 26) break;
    n = n * 26 + code;
  }
  return n - 1;
}

/** The first sheet's part name, and the workbook's date system. */
function firstSheet(part: (name: string) => string | null, deadline: number) {
  const workbook = part('xl/workbook.xml');
  const relations = part('xl/_rels/workbook.xml.rels');
  if (!workbook || !relations) throw new SheetError('This .xlsx file is not a workbook.');
  let id: string | undefined;
  let date1904 = false;
  walkXml(workbook, deadline, {
    open(name, a) {
      if (name === 'sheet') id ??= a['r:id'];
      if (name === 'workbookPr') date1904 = a.date1904 === '1' || a.date1904 === 'true';
    },
  });
  let target: string | undefined;
  walkXml(relations, deadline, {
    open(name, a) {
      if (name === 'Relationship' && a.Id === id) target = a.Target;
    },
  });
  if (!target) throw new SheetError('This .xlsx file has no sheet.');
  return { name: target.startsWith('/') ? target.slice(1) : `xl/${target}`, date1904 };
}

/** Texts that cells point to by number. */
function sharedStrings(xml: string, deadline: number): string[] {
  const out: string[] = [];
  let current = '';
  let inText = false;
  /** Pronunciation guides are not part of the text. */
  let phonetic = false;
  walkXml(xml, deadline, {
    open(name) {
      if (name === 'si') current = '';
      else if (name === 'rPh') phonetic = true;
      else if (name === 't') inText = !phonetic;
    },
    text(t) {
      if (inText) current += t;
    },
    close(name) {
      if (name === 't') inText = false;
      else if (name === 'rPh') phonetic = false;
      else if (name === 'si') {
        if (out.length >= MAX_STRINGS) throw new SheetError('The file holds too much text.');
        out.push(current);
      }
    },
  });
  return out;
}

function readXlsx(bytes: Buffer, limits: SheetLimits): Sheet {
  const deadline = Date.now() + DEADLINE_MS;
  const part = openZip(bytes);
  if (/macroEnabled/i.test(part('[Content_Types].xml') ?? '')) {
    throw new SheetError('Files with macros are not accepted.');
  }
  const sheet = firstSheet(part, deadline);
  const strings = part('xl/sharedStrings.xml');
  const shared = strings ? sharedStrings(strings, deadline) : [];
  const xml = part(sheet.name);
  if (!xml) throw new SheetError('This .xlsx file has no sheet.');

  const rows: SheetRow[] = [];
  let rowNo = 0;
  let cells: SheetCell[] = [];
  let type = 'n';
  let column = 0;
  let value = '';
  let reading = false;
  walkXml(xml, deadline, {
    open(name, a) {
      if (name === 'row') {
        rowNo = a.r ? Number(a.r) : rowNo + 1;
        cells = [];
        column = -1;
      } else if (name === 'c') {
        column = a.r ? columnIndex(a.r) : column + 1;
        type = a.t ?? 'n';
        value = '';
      } else if (name === 'f') {
        throw new SheetError(
          `Row ${rowNo}: formulas are not accepted. Copy the sheet and paste as values.`,
        );
      } else if (name === 'v' || name === 't') reading = true;
    },
    text(t) {
      if (reading) value += t;
    },
    close(name) {
      if (name === 'v' || name === 't') reading = false;
      else if (name === 'c') {
        const numeric = type === 'n' && value !== '';
        const text = (
          type === 's' ? (shared[Number(value)] ?? '') : numeric ? clean(value) : value
        ).trim();
        if (text === '') return;
        if (column < 0 || column >= limits.maxColumns) {
          throw new SheetError('The file has too many columns.');
        }
        while (cells.length < column) cells.push({ text: '', numeric: false });
        cells[column] = { text: checkCell(text, limits, rowNo), numeric };
      } else if (name === 'row' && cells.length > 0) {
        if (rows.length >= limits.maxRows) throw tooManyRows(limits.maxRows);
        rows.push({ no: rowNo, cells });
      }
    },
  });
  return { rows, date1904: sheet.date1904 };
}
