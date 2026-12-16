import { crc32, inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { renderReportPdf, renderReportXlsx, safeText, type ReportData } from './index.js';

const data: ReportData = {
  title: 'Sales Book',
  company: { name: 'Made-up Trading & Sons', tin: '123-456-789-00000' },
  branch: 'All branches',
  period: '2026-12-01 to 2026-12-16',
  generatedAt: '2026-12-16 20:00',
  generatedBy: 'Test Person',
  columns: [
    { key: 'name', label: 'Buyer' },
    { key: 'total', label: 'Total', type: 'money', total: true },
  ],
  rows: [
    { name: '=HYPERLINK("http://example.test","x")', total: '1234.50' },
    { name: '<b>A & B</b>\u0007', total: '-10.00' },
  ],
  totals: { name: 'Total', total: '1224.50' },
  notes: ['Made-up note.'],
  software: { name: 'EIRS', version: '0.1.0', release: 'test' },
};

/** Reads a zip by its central directory, checking every checksum. */
function unzip(zip: Buffer): Map<string, string> {
  const end = zip.length - 22;
  expect(zip.readUInt32LE(end)).toBe(0x06054b50);
  let at = zip.readUInt32LE(end + 16);
  const files = new Map<string, string>();
  for (let i = 0; i < zip.readUInt16LE(end + 10); i++) {
    expect(zip.readUInt32LE(at)).toBe(0x02014b50);
    const crc = zip.readUInt32LE(at + 16);
    const size = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
    const start = local + 30 + zip.readUInt16LE(local + 26);
    const content = inflateRawSync(zip.subarray(start, start + size));
    expect(crc32(content)).toBe(crc);
    files.set(name, content.toString('utf8'));
    at += 46 + nameLength;
  }
  return files;
}

describe('spreadsheet export', () => {
  const sheet = unzip(renderReportXlsx(data)).get('xl/worksheets/sheet1.xml')!;

  it('keeps text that looks like a formula as text (SEC-IN-3)', () => {
    for (const start of ['=', '+', '-', '@', '\t', '\r']) {
      expect(safeText(`${start}1+1`)).toBe(`'${start}1+1`);
    }
    expect(safeText('Plain')).toBe('Plain');
    expect(sheet).toContain("'=HYPERLINK(&quot;http://example.test&quot;");
    expect(sheet).not.toContain('<f>');
  });

  it('escapes markup and drops characters XML cannot hold', () => {
    expect(sheet).toContain('&lt;b&gt;A &amp; B&lt;/b&gt;<');
  });

  it('writes amounts as numbers, digit for digit', () => {
    expect(sheet).toContain('<v>1234.50</v>');
    expect(sheet).toContain('<v>-10.00</v>');
    expect(sheet).toContain('<v>1224.50</v>');
  });

  it('names the software and version at the bottom', () => {
    expect(sheet).toContain('EIRS 0.1.0 (test)');
    expect(sheet).toContain('<oddFooter>');
  });

  it('is the same file for the same report', () => {
    expect(renderReportXlsx(data).equals(renderReportXlsx(data))).toBe(true);
  });
});

describe('report PDF', () => {
  it('prints the heading, rows, totals and the software version', async () => {
    const { pdf, text } = await renderReportPdf(data);
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(text).toEqual(
      expect.arrayContaining(['Sales Book', 'Buyer', '1,234.50', '-10.00', '1,224.50']),
    );
    expect(text.some((t) => t.startsWith('EIRS 0.1.0 (test)'))).toBe(true);
    expect(text).toContain('Page 1 of 1');
  });

  it('repeats the column headings on every page', async () => {
    const rows = Array.from({ length: 200 }, (_, i) => ({ name: `Buyer ${i}`, total: '1.00' }));
    const { text } = await renderReportPdf({ ...data, rows });
    const pages = text.filter((t) => t.startsWith('Page ')).length;
    expect(pages).toBeGreaterThan(1);
    expect(text.filter((t) => t === 'Buyer')).toHaveLength(pages);
  });
});
