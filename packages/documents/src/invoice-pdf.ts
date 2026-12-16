/**
 * The printed invoice (system-design §7.4; RR 7-2024 §6(B)). Drawn from the issued record only.
 * The same record gives the same bytes: the PDF's dates are the issue time.
 *
 * BIR's final field list is still to be confirmed, so keep the layout here, in one place.
 */
import { amount, longDate } from './format.js';
import { buyerBlock, sellerHeader, type Buyer, type Seller, type Software } from './blocks.js';
import { LEFT, startPage, type Rendered } from './page.js';

export interface InvoicePdfData {
  seller: Seller;
  serialNo: string;
  issuedAt: Date;
  buyer: Buyer;
  /** A replacement e-invoice for a manual invoice issued during an outage. */
  replaces?: { number: string; date: Date } | null;
  /** The earlier invoice this one adds charges to. */
  additionTo?: string | null;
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
  software: Software;
  /** Printed on copies after the first, and on cancelled invoices. */
  reprint: boolean;
  cancelled: boolean;
  /** Made in a test company (sandbox): stamped so it cannot pass as a real document. */
  test?: boolean;
}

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
export function renderInvoicePdf(d: InvoicePdfData): Promise<Rendered> {
  const page = startPage({
    title: `Invoice ${d.serialNo}`,
    author: d.seller.registeredName,
    creator: `${d.software.name} ${d.software.version}`,
    date: d.issuedAt,
  });
  sellerHeader(page, d.seller, {
    title: 'INVOICE',
    serialNo: d.serialNo,
    date: d.issuedAt,
    cancelled: d.cancelled,
    reprint: d.reprint,
    test: d.test,
  });
  buyerBlock(page, d.buyer);
  if (d.replaces) {
    page.line(
      `Replaces manual invoice No. ${d.replaces.number} dated ${longDate(d.replaces.date)}`,
      { bold: true },
    );
    page.y += 6;
  }
  if (d.additionTo) {
    page.line(`Additional charges to Invoice No. ${d.additionTo}`, { bold: true });
    page.y += 6;
  }

  // ── lines ──
  const header = () => {
    for (const c of COLUMNS) page.put(c.label, c.x, page.y, { w: c.w, bold: true, right: c.right });
    page.y += 14;
    page.rule();
    page.y += 4;
  };
  header();
  for (const l of d.lines) {
    const description = `${l.description}${TAX_MARK[l.taxType]}`;
    const height = Math.max(12, page.height(description, COLUMNS[2].w));
    page.room(height + 3, header);
    const cells = [
      amount(l.qty).replace(/\.00$/, ''),
      l.unit,
      description,
      `${amount(l.unitPrice)}${l.priceIncludesVat ? '' : ' +VAT'}`,
      amount(l.discount),
      amount(l.total),
    ];
    COLUMNS.forEach((c, i) => page.put(cells[i]!, c.x, page.y, { w: c.w, right: c.right }));
    page.y += height + 3;
  }
  page.rule();
  page.y += 6;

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
  page.room(rows.length * 14 + 10);
  for (const [label, value, strong] of rows) {
    page.put(label, LEFT + 240, page.y, {
      w: 190,
      right: true,
      bold: strong,
      size: strong ? 11 : 9,
    });
    page.put(amount(value), LEFT + 435, page.y, {
      w: 80,
      right: true,
      bold: strong,
      size: strong ? 11 : 9,
    });
    page.y += strong ? 16 : 13;
  }
  if (d.lines.some((l) => l.taxType !== 'VATABLE')) {
    page.line('(E) VAT-exempt item   (Z) zero-rated item', { size: 8 });
  }
  page.y += 8;

  // ── special discounts: ID details, amounts and a signature line ──
  for (const c of d.claims) {
    page.room(92);
    page.rule();
    page.y += 4;
    page.line(`${c.title} discount`, { bold: true });
    page.line(`Name: ${c.holderName}`);
    page.line(`${c.idType}: ${c.idNumber}`);
    if (c.childName) page.line(`Child's name: ${c.childName}`);
    page.line(
      `Discount: ${amount(c.discount)}   VAT removed: ${amount(c.vatRemoved)}   Amount after discount: ${amount(c.net)}`,
    );
    page.y += 10;
    page.line('Signature: ______________________________');
    page.y += 4;
  }

  if (d.notes) {
    page.room(30);
    page.line(`Notes: ${d.notes}`);
    page.y += 6;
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
  page.room(footer.length * 11 + 10);
  page.rule();
  page.y += 4;
  for (const line of footer) page.line(line, { size: 7.5 });

  return page.finish(`Invoice ${d.serialNo}`);
}
