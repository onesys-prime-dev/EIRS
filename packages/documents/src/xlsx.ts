/**
 * A report as an Excel workbook (one sheet). Written here rather than with a library (D-16):
 * the file only ever holds text and numbers, never a formula.
 */
import { crc32, deflateRawSync } from 'node:zlib';
import { footerLine, headingLines, type CellType, type ReportData } from './report.js';

/**
 * Text a spreadsheet could read as a formula gets a leading apostrophe (SEC-IN-3). Cells are
 * stored as text anyway; this covers a later "save as CSV" and reopening.
 */
export const safeText = (s: string): string => (/^[=+\-@\t\r]/.test(s) ? `'${s}` : s);

/** XML 1.0 cannot hold most control characters, even escaped. */
function xmlCharacter(ch: string): boolean {
  const c = ch.codePointAt(0)!;
  if (c === 0x9 || c === 0xa || c === 0xd) return true;
  return (c >= 0x20 && c <= 0xd7ff) || (c >= 0xe000 && c <= 0xfffd) || c >= 0x10000;
}

const escape = (s: string): string =>
  Array.from(s)
    .filter(xmlCharacter)
    .join('')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

/** A plain decimal number: digits, at most one point, perhaps a minus sign. */
const isNumber = (v: string): boolean => /^-?\d+$/.test(v.replace('.', ''));
/** Excel's limit for one cell. */
const MAX_TEXT = 32_767;

/** Index into the styles below. Bold is the plain style plus one. */
const STYLE: Record<CellType, number> = { text: 0, money: 2, number: 4 };

function column(index: number): string {
  let name = '';
  for (let n = index; n >= 0; n = Math.floor(n / 26) - 1) {
    name = String.fromCharCode(65 + (n % 26)) + name;
  }
  return name;
}

function cell(ref: string, value: string, type: CellType, bold: boolean): string {
  const style = STYLE[type] + (bold ? 1 : 0);
  if (value === '') return '';
  // The digits go in as they are: no conversion to floating point on the way.
  if (type !== 'text' && isNumber(value)) {
    return `<c r="${ref}" s="${style}"><v>${value}</v></c>`;
  }
  const text = escape(safeText(value).slice(0, MAX_TEXT));
  return `<c r="${ref}" s="${bold ? 1 : 0}" t="inlineStr"><is><t xml:space="preserve">${text}</t></is></c>`;
}

function sheet(d: ReportData): string {
  const rows: string[] = [];
  const add = (values: [string, CellType][], bold = false) => {
    const r = rows.length + 1;
    const cells = values.map(([v, t], i) => cell(`${column(i)}${r}`, v, t, bold)).join('');
    rows.push(`<row r="${r}">${cells}</row>`);
  };
  for (const line of headingLines(d)) add([[line, 'text']], true);
  add([]);
  add(
    d.columns.map((c) => [c.label, 'text']),
    true,
  );
  const headerRow = rows.length;
  const values = (row: Readonly<Record<string, string>>) =>
    d.columns.map((c): [string, CellType] => [row[c.key] ?? '', c.type ?? 'text']);
  for (const row of d.rows) add(values(row));
  if (d.totals) add(values(d.totals), true);
  add([]);
  for (const note of d.notes) add([[note, 'text']]);
  add([[footerLine(d), 'text']]);

  const widths = d.columns
    .map(
      (c, i) =>
        `<col min="${i + 1}" max="${i + 1}" width="${16 * (c.width ?? 1)}" customWidth="1"/>`,
    )
    .join('');
  // "&" starts a code in a header or footer, so it is doubled.
  const footer = escape(`&L${footerLine(d).replaceAll('&', '&&')}&R&P / &N`);
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<sheetViews><sheetView workbookViewId="0">' +
    `<pane ySplit="${headerRow}" topLeftCell="A${headerRow + 1}" state="frozen"/>` +
    '</sheetView></sheetViews>' +
    `<cols>${widths}</cols>` +
    `<sheetData>${rows.join('')}</sheetData>` +
    '<pageMargins left="0.3" right="0.3" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>' +
    '<pageSetup paperSize="9" orientation="landscape"/>' +
    `<headerFooter><oddFooter>${footer}</oddFooter></headerFooter>` +
    '</worksheet>'
  );
}

const DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const SPREADSHEET = 'application/vnd.openxmlformats-officedocument.spreadsheetml';

const contentTypes =
  `${DECLARATION}<Types xmlns="${PACKAGE}/content-types">` +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  `<Override PartName="/xl/workbook.xml" ContentType="${SPREADSHEET}.sheet.main+xml"/>` +
  `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="${SPREADSHEET}.worksheet+xml"/>` +
  `<Override PartName="/xl/styles.xml" ContentType="${SPREADSHEET}.styles+xml"/>` +
  '</Types>';

const relationships = (items: [string, string][]) =>
  `${DECLARATION}<Relationships xmlns="${PACKAGE}/relationships">` +
  items
    .map(
      ([type, target], i) =>
        `<Relationship Id="rId${i + 1}" Type="${OFFICE}/${type}" Target="${target}"/>`,
    )
    .join('') +
  '</Relationships>';

const workbook = (name: string) =>
  `${DECLARATION}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ` +
  `xmlns:r="${OFFICE}"><sheets><sheet name="${escape(name)}" sheetId="1" r:id="rId1"/></sheets></workbook>`;

// Number formats 3 and 4 are Excel's built-in "#,##0" and "#,##0.00".
const xf = (numFmt: number, font: number) =>
  `<xf numFmtId="${numFmt}" fontId="${font}" fillId="0" borderId="0" xfId="0"` +
  `${numFmt ? ' applyNumberFormat="1"' : ''}${font ? ' applyFont="1"' : ''}/>`;
const styles =
  `${DECLARATION}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
  '<fonts count="2"><font><sz val="10"/><name val="Calibri"/></font>' +
  '<font><b/><sz val="10"/><name val="Calibri"/></font></fonts>' +
  '<fills count="2"><fill><patternFill patternType="none"/></fill>' +
  '<fill><patternFill patternType="gray125"/></fill></fills>' +
  '<borders count="1"><border/></borders>' +
  '<cellStyleXfs count="1"><xf/></cellStyleXfs>' +
  `<cellXfs count="6">${[0, 4, 3].map((f) => xf(f, 0) + xf(f, 1)).join('')}</cellXfs>` +
  '</styleSheet>';

/** A zip file. Every entry has the same fixed date, so the same report gives the same bytes. */
function zip(entries: [string, string][]): Buffer {
  const files: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [path, content] of entries) {
    const name = Buffer.from(path);
    const data = Buffer.from(content);
    const packed = deflateRawSync(data);
    // version needed, flags (UTF-8 names), method (deflate), time, date 1980-01-01,
    // then checksum, both sizes, name length, extra length.
    const common = Buffer.alloc(26);
    [20, 0x0800, 8, 0, 0x21].forEach((v, i) => common.writeUInt16LE(v, i * 2));
    common.writeUInt32LE(crc32(data), 10);
    common.writeUInt32LE(packed.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(name.length, 22);

    const local = Buffer.alloc(4);
    local.writeUInt32LE(0x04034b50);
    files.push(local, common, name, packed);

    const entry = Buffer.alloc(6);
    entry.writeUInt32LE(0x02014b50);
    entry.writeUInt16LE(20, 4);
    const tail = Buffer.alloc(14); // comment, disk, attributes, then where the file starts
    tail.writeUInt32LE(offset, 10);
    directory.push(entry, common, tail, name);
    offset += 4 + common.length + name.length + packed.length;
  }
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, central, end]);
}

export function renderReportXlsx(d: ReportData): Buffer {
  const name = d.title.replace(/[[\]:*?/\\]/g, ' ').slice(0, 31);
  return zip([
    ['[Content_Types].xml', contentTypes],
    ['_rels/.rels', relationships([['officeDocument', 'xl/workbook.xml']])],
    ['xl/workbook.xml', workbook(name)],
    [
      'xl/_rels/workbook.xml.rels',
      relationships([
        ['worksheet', 'worksheets/sheet1.xml'],
        ['styles', 'styles.xml'],
      ]),
    ],
    ['xl/styles.xml', styles],
    ['xl/worksheets/sheet1.xml', sheet(d)],
  ]);
}
