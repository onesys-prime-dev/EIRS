/** A report as a landscape PDF: the column headings repeat on every page. */
import { createRequire } from 'node:module';
import PDFDocument from 'pdfkit';
import { amount } from './format.js';
import type { Rendered } from './page.js';
import { footerLine, headingLines, type ReportData, type ReportRow } from './report.js';

const require = createRequire(import.meta.url);
const FONT = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf');
const BOLD = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf');

const MARGIN = 28;
const PAGE_WIDTH = 841.89;
const WIDTH = PAGE_WIDTH - 2 * MARGIN;
const BOTTOM = 555;
const SIZE = 7;
const GAP = 4;
/** A cell longer than this is cut on paper; the spreadsheet has all of it. */
const MAX_CELL = 300;

export function renderReportPdf(d: ReportData): Promise<Rendered> {
  const doc = new PDFDocument({
    size: 'A4',
    layout: 'landscape',
    margin: MARGIN,
    bufferPages: true,
    info: { Title: d.title, Author: d.company.name, Creator: d.software.name },
  });
  const chunks: Buffer[] = [];
  const text: string[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Rendered>((resolve, reject) => {
    doc.on('end', () => resolve({ pdf: Buffer.concat(chunks), text }));
    doc.on('error', reject);
  });
  doc.registerFont('regular', FONT);
  doc.registerFont('bold', BOLD);

  const units = d.columns.reduce((n, c) => n + (c.width ?? 1), 0);
  const widths = d.columns.map((c) => (WIDTH * (c.width ?? 1)) / units);
  let y = MARGIN;

  const write = (s: string, x: number, at: number, w: number, right: boolean) => {
    doc.text(s, x, at, { width: w, align: right ? 'right' : 'left' });
    text.push(s);
  };
  const line = (s: string, size: number, bold: boolean) => {
    doc.font(bold ? 'bold' : 'regular').fontSize(size);
    write(s, MARGIN, y, WIDTH, false);
    y += doc.heightOfString(s, { width: WIDTH }) + 1;
  };
  const rule = () => {
    doc
      .moveTo(MARGIN, y)
      .lineTo(MARGIN + WIDTH, y)
      .lineWidth(0.4)
      .strokeColor('#888')
      .stroke();
    y += 2;
  };

  /** One table row; the tallest cell sets its height. */
  const row = (cells: string[], bold: boolean, again?: () => void) => {
    doc.font(bold ? 'bold' : 'regular').fontSize(SIZE);
    const heights = cells.map((s, i) => doc.heightOfString(s || ' ', { width: widths[i]! - GAP }));
    const height = Math.max(...heights) + 3;
    if (y + height > BOTTOM) {
      doc.addPage();
      y = MARGIN;
      again?.();
      doc.font(bold ? 'bold' : 'regular').fontSize(SIZE);
    }
    let x = MARGIN;
    cells.forEach((s, i) => {
      if (s) write(s, x, y, widths[i]! - GAP, (d.columns[i]!.type ?? 'text') !== 'text');
      x += widths[i]!;
    });
    y += height;
  };

  const cells = (r: ReportRow) =>
    d.columns.map((c) => {
      const v = r[c.key] ?? '';
      if (c.type === 'money' && v !== '') return amount(v);
      return v.length > MAX_CELL ? `${v.slice(0, MAX_CELL)}…` : v;
    });
  const header = () => {
    row(
      d.columns.map((c) => c.label),
      true,
    );
    rule();
  };

  const [company = '', tin = '', title = '', filters = ''] = headingLines(d);
  line(company, 11, true);
  line(tin, 8, false);
  line(title, 10, true);
  line(filters, 8, false);
  y += 6;
  header();
  for (const r of d.rows) row(cells(r), false, header);
  if (d.rows.length === 0) line('Nothing to report.', 8, false);
  if (d.totals) {
    rule();
    row(cells(d.totals), true, header);
  }
  y += 8;
  for (const note of d.notes) {
    if (y + 12 > BOTTOM) {
      doc.addPage();
      y = MARGIN;
    }
    line(note, SIZE, false);
  }

  const { count } = doc.bufferedPageRange();
  for (let i = 0; i < count; i++) {
    doc.switchToPage(i);
    // Written below the margin without letting PDFKit start another page.
    doc.page.margins.bottom = 0;
    doc.font('regular').fontSize(6.5).fillColor('black');
    write(footerLine(d), MARGIN, 570, WIDTH - 80, false);
    write(`Page ${i + 1} of ${count}`, MARGIN + WIDTH - 80, 570, 80, true);
  }
  doc.end();
  return done;
}
