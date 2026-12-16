/**
 * The page helpers every printed document uses. The same data gives the same bytes: a PDF's own
 * dates are the document's date, never the clock.
 */
import { createRequire } from 'node:module';
import PDFDocument from 'pdfkit';

const require = createRequire(import.meta.url);
const FONT = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf');
const BOLD = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf');

export const LEFT = 40;
export const WIDTH = 515;
const BOTTOM = 780;

export interface PutOptions {
  w?: number;
  size?: number;
  bold?: boolean;
  right?: boolean;
  color?: string;
}

export interface Rendered {
  pdf: Buffer;
  /** Every string printed (for tests). */
  text: string[];
}

export function startPage(info: { title: string; author: string; creator: string; date: Date }) {
  const doc = new PDFDocument({
    size: 'A4',
    margin: LEFT,
    bufferPages: true,
    info: {
      Title: info.title,
      Author: info.author,
      Creator: info.creator,
      CreationDate: info.date,
      ModDate: info.date,
    },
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

  const page = {
    /** Where the next block starts. */
    y: LEFT,
    /** Writes wrapped text at (x, at) and returns its height. */
    put(s: string, x: number, at: number, opts: PutOptions = {}): number {
      const w = opts.w ?? WIDTH;
      doc
        .font(opts.bold ? 'bold' : 'regular')
        .fontSize(opts.size ?? 9)
        .fillColor(opts.color ?? 'black');
      const height = doc.heightOfString(s, { width: w });
      doc.text(s, x, at, { width: w, align: opts.right ? 'right' : 'left', lineBreak: true });
      text.push(s);
      return height;
    },
    /** Writes at the left margin and moves down. */
    line(s: string, opts: PutOptions = {}): void {
      page.y += page.put(s, LEFT, page.y, opts);
    },
    height(s: string, w: number, size = 9): number {
      doc.font('regular').fontSize(size);
      return doc.heightOfString(s, { width: w });
    },
    rule(): void {
      doc
        .moveTo(LEFT, page.y)
        .lineTo(LEFT + WIDTH, page.y)
        .lineWidth(0.5)
        .strokeColor('#666')
        .stroke();
    },
    /** Starts a new page when the next block would not fit. */
    room(needed: number, again?: () => void): void {
      if (page.y + needed <= BOTTOM) return;
      doc.addPage();
      page.y = LEFT;
      again?.();
    },
    /** Numbers the pages (if there are several) and closes the file. */
    finish(label: string): Promise<Rendered> {
      const { count } = doc.bufferedPageRange();
      if (count > 1) {
        for (let i = 0; i < count; i++) {
          doc.switchToPage(i);
          // Written below the margin without letting PDFKit start another page.
          doc.page.margins.bottom = 0;
          page.put(`${label} — page ${i + 1} of ${count}`, LEFT, 810, { size: 7, right: true });
        }
      }
      doc.end();
      return done;
    },
  };
  return page;
}

export type Page = ReturnType<typeof startPage>;
