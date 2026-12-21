/** The seller and buyer blocks shared by invoices and memos (RR 7-2024 §6(B)). */
import { clockTime, longDate, tin } from './format.js';
import { LEFT, type Page } from './page.js';

export interface Seller {
  registeredName: string;
  tradeName: string | null;
  businessStyle: string | null;
  tin: string;
  branchCode: string;
  address: string;
  vatRegistered: boolean;
}

export interface Buyer {
  name: string | null;
  address: string | null;
  tin: string | null;
  branchCode: string | null;
}

export interface Software {
  name: string;
  version: string;
  release: string;
}

const RED = '#b00020';

/** Seller on the left; the document's title, number, date and stamps on the right. */
export function sellerHeader(
  page: Page,
  seller: Seller,
  doc: {
    title: string;
    serialNo: string;
    date: Date;
    cancelled: boolean;
    reprint: boolean;
    test?: boolean;
  },
): void {
  const top = page.y;
  const left = { w: 300 };
  page.line(seller.registeredName, { ...left, size: 13, bold: true });
  if (seller.tradeName) page.line(seller.tradeName, left);
  if (seller.businessStyle) page.line(seller.businessStyle, left);
  page.line(seller.address, left);
  page.line(
    `${seller.vatRegistered ? 'VAT' : 'Non-VAT'} Reg TIN: ${tin(seller.tin, seller.branchCode)}`,
    left,
  );

  const rx = LEFT + 315;
  const right = { w: 200, right: true };
  let ry = top;
  ry += page.put(doc.title, rx, ry, { ...right, size: 22, bold: true });
  ry += page.put(`No. ${doc.serialNo}`, rx, ry, { ...right, size: 13, bold: true });
  ry += page.put(`Date: ${longDate(doc.date)}`, rx, ry, right);
  ry += page.put(`Time: ${clockTime(doc.date)}`, rx, ry, right);
  const stamp = { ...right, size: 14, bold: true, color: RED };
  if (doc.test) ry += page.put('TEST - NOT VALID', rx, ry, stamp);
  if (doc.cancelled) ry += page.put('CANCELLED', rx, ry, stamp);
  if (doc.reprint) ry += page.put('REPRINT', rx, ry, stamp);
  page.y = Math.max(page.y, ry) + 8;
  page.rule();
  page.y += 6;
}

/** Lines are left blank when there is nothing to print. */
export function buyerBlock(page: Page, buyer: Buyer): void {
  const blank = '______________________________';
  const buyerTin = buyer.tin ? tin(buyer.tin, buyer.branchCode ?? '00000') : blank;
  page.line(`Sold to: ${buyer.name ?? blank}`, { bold: true });
  page.line(`TIN: ${buyerTin}`);
  page.line(`Address: ${buyer.address ?? blank}`);
  page.y += 8;
}
