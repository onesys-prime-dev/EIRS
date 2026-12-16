/**
 * The printed credit memo (system-design §7.4). A supplementary document: it says it is not valid
 * for claiming input tax. Seller and buyer come from the invoice it credits.
 */
import { buyerBlock, sellerHeader, type Buyer, type Seller, type Software } from './blocks.js';
import { amount, longDate } from './format.js';
import { LEFT, startPage, type Rendered } from './page.js';

export interface MemoPdfData {
  seller: Seller;
  buyer: Buyer;
  serialNo: string;
  issuedAt: Date;
  invoice: { serialNo: string; issuedAt: Date };
  reasonLabel: string;
  reason: string;
  lines: { qty: string; unit: string; description: string; total: string }[];
  totals: {
    regularDiscount: string;
    specialDiscount: string;
    vatableSales: string;
    vatAmount: string;
    vatExemptSales: string;
    zeroRatedSales: string;
    total: string;
  };
  eisIds: { label: string; id: string }[];
  permitNo: string | null;
  permitDate: Date | null;
  seriesFrom: string;
  seriesTo: string | null;
  software: Software;
  reprint: boolean;
  cancelled: boolean;
  /** Made in a test company (sandbox): stamped so it cannot pass as a real document. */
  test?: boolean;
}

const COLUMNS = [
  { label: 'Qty', x: LEFT, w: 45, right: true },
  { label: 'Unit', x: LEFT + 50, w: 35, right: false },
  { label: 'Description', x: LEFT + 90, w: 330, right: false },
  { label: 'Amount', x: LEFT + 440, w: 75, right: true },
] as const;

export function renderMemoPdf(d: MemoPdfData): Promise<Rendered> {
  const page = startPage({
    title: `Credit memo ${d.serialNo}`,
    author: d.seller.registeredName,
    creator: `${d.software.name} ${d.software.version}`,
    date: d.issuedAt,
  });
  sellerHeader(page, d.seller, {
    title: 'CREDIT MEMO',
    serialNo: d.serialNo,
    date: d.issuedAt,
    cancelled: d.cancelled,
    reprint: d.reprint,
    test: d.test,
  });
  buyerBlock(page, d.buyer);
  page.line(`Credit to Invoice No. ${d.invoice.serialNo} dated ${longDate(d.invoice.issuedAt)}`, {
    bold: true,
  });
  page.line(`Reason: ${d.reasonLabel}. ${d.reason}`);
  page.y += 8;

  const header = () => {
    for (const c of COLUMNS) page.put(c.label, c.x, page.y, { w: c.w, bold: true, right: c.right });
    page.y += 14;
    page.rule();
    page.y += 4;
  };
  header();
  for (const l of d.lines) {
    const height = Math.max(12, page.height(l.description, COLUMNS[2].w));
    page.room(height + 3, header);
    // A price adjustment returns no goods.
    const qty = l.qty === '0' ? '—' : amount(l.qty).replace(/\.00$/, '');
    const cells = [qty, l.unit, l.description, amount(l.total)];
    COLUMNS.forEach((c, i) => page.put(cells[i]!, c.x, page.y, { w: c.w, right: c.right }));
    page.y += height + 3;
  }
  page.rule();
  page.y += 6;

  const t = d.totals;
  const rows: [string, string, boolean?][] = [];
  if (d.seller.vatRegistered) {
    rows.push(
      ['VATable Sales', t.vatableSales],
      ['VAT', t.vatAmount],
      ['VAT-Exempt Sale', t.vatExemptSales],
      ['Zero-rated Sale', t.zeroRatedSales],
    );
  }
  if (t.regularDiscount !== '0.00') rows.push(['Discount reversed', t.regularDiscount]);
  if (t.specialDiscount !== '0.00') rows.push(['Special discount reversed', t.specialDiscount]);
  rows.push(['TOTAL CREDIT (PHP)', t.total, true]);
  page.room(rows.length * 14 + 40);
  for (const [label, value, strong] of rows) {
    const style = { right: true, bold: strong, size: strong ? 11 : 9 };
    page.put(label, LEFT + 240, page.y, { ...style, w: 190 });
    page.put(amount(value), LEFT + 435, page.y, { ...style, w: 80 });
    page.y += strong ? 16 : 13;
  }
  page.y += 8;
  page.line('THIS DOCUMENT IS NOT VALID FOR CLAIM OF INPUT TAX', { bold: true });
  page.y += 8;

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

  return page.finish(`Credit memo ${d.serialNo}`);
}
