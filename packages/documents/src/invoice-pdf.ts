/**
 * The printed invoice (system-design §7.4; RR 7-2024 §6(B)). Drawn from the issued record only.
 * The same record gives the same bytes: the PDF's dates are the issue time.
 *
 * BIR's final field list is still to be confirmed, so keep the layout here, in one place.
 */
import { createRequire } from 'node:module';
import PDFDocument from 'pdfkit';
import { amount, longDate, tin } from './format.js';

const require = createRequire(import.meta.url);
const FONT = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf');
const BOLD = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf');

export interface InvoicePdfData {
  seller: {
    registeredName: string;
    tradeName: string | null;
    businessStyle: string | null;
    tin: string;
    branchCode: string;
    address: string;
    vatRegistered: boolean;
  };
  serialNo: string;
  issuedAt: Date;
  buyer: {
    name: string | null;
    address: string | null;
    tin: string | null;
    branchCode: string | null;
  };
  lines: {
    qty: string;
    unit: string;
    description: string;
    unitPrice: string;
    priceIncludesVat: boolean;
    taxType: 'VATABLE' | 'EXEMPT' | 'ZERO_RATED';
    discount: string;
    total: string;
  }[];
  totals: {
    gross: string;
    regularDiscount: string;
    specialDiscount: string;
    vatRemoved: string;
    vatableSales: string;
    vatAmount: string;
    vatExemptSales: string;
    zeroRatedSales: string;
    totalDue: string;
  };
  claims: {
    title: string;
    idType: string;
    idNumber: string;
    holderName: string;
    childName: string | null;
    discount: string;
    vatRemoved: string;
    net: string;
  }[];
  eisIds: { label: string; id: string }[];
  notes: string | null;
  permitNo: string | null;
  permitDate: Date | null;
  seriesFrom: string;
  seriesTo: string | null;
  software: { name: string; version: string; release: string };
  /** Printed on copies after the first, and on cancelled invoices. */
  reprint: boolean;
  cancelled: boolean;
}

const LEFT = 40;
const WIDTH = 515;
const BOTTOM = 780;

const COLUMNS = [
  { label: 'Qty', x: LEFT, w: 45, right: true },
  { label: 'Unit', x: LEFT + 50, w: 35, right: false },
  { label: 'Description', x: LEFT + 90, w: 190, right: false },
  { label: 'Unit cost', x: LEFT + 285, w: 80, right: true },
  { label: 'Discount', x: LEFT + 370, w: 65, right: true },
  { label: 'Amount', x: LEFT + 440, w: 75, right: true },
] as const;

const TAX_MARK = { VATABLE: '', EXEMPT: ' (E)', ZERO_RATED: ' (Z)' } as const;

/** Returns the PDF and every string printed on it (for tests). */
export function renderInvoicePdf(d: InvoicePdfData): Promise<{ pdf: Buffer; text: string[] }> {
  const doc = new PDFDocument({
    size: 'A4',
    margin: LEFT,
    bufferPages: true,
    info: {
      Title: `Invoice ${d.serialNo}`,
      Author: d.seller.registeredName,
      Creator: `${d.software.name} ${d.software.version}`,
      CreationDate: d.issuedAt,
      ModDate: d.issuedAt,
    },
  });
  const chunks: Buffer[] = [];
  const text: string[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<{ pdf: Buffer; text: string[] }>((resolve, reject) => {
    doc.on('end', () => resolve({ pdf: Buffer.concat(chunks), text }));
    doc.on('error', reject);
  });

  doc.registerFont('regular', FONT);
  doc.registerFont('bold', BOLD);

  let y = LEFT;
  /** Writes wrapped text at (x, y) and returns its height. */
  const put = (
    s: string,
    x: number,
    at: number,
    opts: { w?: number; size?: number; bold?: boolean; right?: boolean; color?: string } = {},
  ): number => {
    const w = opts.w ?? WIDTH;
    doc
      .font(opts.bold ? 'bold' : 'regular')
      .fontSize(opts.size ?? 9)
      .fillColor(opts.color ?? 'black');
    const height = doc.heightOfString(s, { width: w });
    doc.text(s, x, at, { width: w, align: opts.right ? 'right' : 'left', lineBreak: true });
    text.push(s);
    return height;
  };
  const rule = (at: number) => {
    doc
      .moveTo(LEFT, at)
      .lineTo(LEFT + WIDTH, at)
      .lineWidth(0.5)
      .strokeColor('#666')
      .stroke();
  };
  /** Starts a new page when the next block would not fit. */
  const room = (needed: number, again?: () => void) => {
    if (y + needed <= BOTTOM) return;
    doc.addPage();
    y = LEFT;
    again?.();
  };

  // ── seller (left) and the document (right) ──
  const top = y;
  y += put(d.seller.registeredName, LEFT, y, { w: 300, size: 13, bold: true });
  if (d.seller.tradeName) y += put(d.seller.tradeName, LEFT, y, { w: 300 });
  if (d.seller.businessStyle) y += put(d.seller.businessStyle, LEFT, y, { w: 300 });
  y += put(d.seller.address, LEFT, y, { w: 300 });
  y += put(
    `${d.seller.vatRegistered ? 'VAT' : 'Non-VAT'} Reg TIN: ${tin(d.seller.tin, d.seller.branchCode)}`,
    LEFT,
    y,
    { w: 300 },
  );

  const rx = LEFT + 315;
  let ry = top;
  ry += put('INVOICE', rx, ry, { w: 200, size: 22, bold: true, right: true });
  ry += put(`No. ${d.serialNo}`, rx, ry, { w: 200, size: 13, bold: true, right: true });
  ry += put(`Date: ${longDate(d.issuedAt)}`, rx, ry, { w: 200, right: true });
  if (d.cancelled) {
    ry += put('CANCELLED', rx, ry, { w: 200, size: 14, bold: true, right: true, color: '#b00020' });
  }
  if (d.reprint) {
    ry += put('REPRINT', rx, ry, { w: 200, size: 14, bold: true, right: true, color: '#b00020' });
  }
  y = Math.max(y, ry) + 8;
  rule(y);
  y += 6;

  // ── buyer: lines are left blank when there is nothing to print ──
  const blank = '______________________________';
  const buyerTin = d.buyer.tin ? tin(d.buyer.tin, d.buyer.branchCode ?? '00000') : blank;
  y += put(`Sold to: ${d.buyer.name ?? blank}`, LEFT, y, { bold: true });
  y += put(`TIN: ${buyerTin}`, LEFT, y);
  y += put(`Address: ${d.buyer.address ?? blank}`, LEFT, y);
  y += 8;

  // ── lines ──
  const header = () => {
    for (const c of COLUMNS) put(c.label, c.x, y, { w: c.w, bold: true, right: c.right });
    y += 14;
    rule(y);
    y += 4;
  };
  header();
  for (const l of d.lines) {
    const description = `${l.description}${TAX_MARK[l.taxType]}`;
    doc.font('regular').fontSize(9);
    const height = Math.max(12, doc.heightOfString(description, { width: COLUMNS[2].w }));
    room(height + 3, header);
    const cells = [
      amount(l.qty).replace(/\.00$/, ''),
      l.unit,
      description,
      `${amount(l.unitPrice)}${l.priceIncludesVat ? '' : ' +VAT'}`,
      amount(l.discount),
      amount(l.total),
    ];
    COLUMNS.forEach((c, i) => put(cells[i]!, c.x, y, { w: c.w, right: c.right }));
    y += height + 3;
  }
  rule(y);
  y += 6;

  // ── totals ──
  const t = d.totals;
  const rows: [string, string, boolean?][] = [['Total sales', t.gross]];
  if (t.regularDiscount !== '0.00') rows.push(['Less: discount', t.regularDiscount]);
  if (t.specialDiscount !== '0.00') rows.push(['Less: special discount', t.specialDiscount]);
  if (t.vatRemoved !== '0.00') rows.push(['Less: VAT on discounted sale', t.vatRemoved]);
  if (d.seller.vatRegistered) {
    rows.push(
      ['VATable Sales', t.vatableSales],
      ['VAT', t.vatAmount],
      ['VAT-Exempt Sale', t.vatExemptSales],
      ['Zero-rated Sale', t.zeroRatedSales],
    );
  }
  rows.push(['TOTAL AMOUNT DUE (PHP)', t.totalDue, true]);
  room(rows.length * 14 + 10);
  for (const [label, value, strong] of rows) {
    put(label, LEFT + 240, y, { w: 190, right: true, bold: strong, size: strong ? 11 : 9 });
    put(amount(value), LEFT + 435, y, { w: 80, right: true, bold: strong, size: strong ? 11 : 9 });
    y += strong ? 16 : 13;
  }
  if (d.lines.some((l) => l.taxType !== 'VATABLE')) {
    y += put('(E) VAT-exempt item   (Z) zero-rated item', LEFT, y, { size: 8 });
  }
  y += 8;

  // ── special discounts: ID details, amounts and a signature line ──
  for (const c of d.claims) {
    room(92);
    rule(y);
    y += 4;
    y += put(`${c.title} discount`, LEFT, y, { bold: true });
    y += put(`Name: ${c.holderName}`, LEFT, y);
    y += put(`${c.idType}: ${c.idNumber}`, LEFT, y);
    if (c.childName) y += put(`Child's name: ${c.childName}`, LEFT, y);
    y += put(
      `Discount: ${amount(c.discount)}   VAT removed: ${amount(c.vatRemoved)}   Amount after discount: ${amount(c.net)}`,
      LEFT,
      y,
    );
    y += 10;
    y += put('Signature: ______________________________', LEFT, y);
    y += 4;
  }

  if (d.notes) {
    room(30);
    y += put(`Notes: ${d.notes}`, LEFT, y) + 6;
  }

  // ── permit, series, e-invoice IDs and software ──
  const footer = [
    d.permitNo
      ? `Acknowledgement Certificate / PTU No. ${d.permitNo}${d.permitDate ? `, issued ${longDate(d.permitDate)}` : ''}`
      : 'Acknowledgement Certificate / PTU No. ______________',
    `Approved serial numbers: ${d.seriesFrom} to ${d.seriesTo ?? '(no upper limit)'}`,
    ...d.eisIds.map((e) => `EIS unique ID (${e.label}): ${e.id}`),
    `${d.software.name} version ${d.software.version}, release ${d.software.release}`,
  ];
  room(footer.length * 11 + 10);
  rule(y);
  y += 4;
  for (const line of footer) y += put(line, LEFT, y, { size: 7.5 });

  const { count } = doc.bufferedPageRange();
  if (count > 1) {
    for (let i = 0; i < count; i++) {
      doc.switchToPage(i);
      // Written below the margin without letting PDFKit start another page.
      doc.page.margins.bottom = 0;
      put(`Invoice ${d.serialNo} — page ${i + 1} of ${count}`, LEFT, 810, { size: 7, right: true });
    }
  }
  doc.end();
  return done;
}
