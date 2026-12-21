import { describe, expect, it } from 'vitest';
import { clockTime } from './format.js';
import { amount, renderInvoicePdf, type InvoicePdfData } from './index.js';

const sample: InvoicePdfData = {
  seller: {
    registeredName: 'Sample Trading Corporation',
    tradeName: 'Sample Mart',
    businessStyle: 'Retail',
    tin: '123456789',
    branchCode: '00000',
    address: '1 Sample St., Brgy. Uno, Sample City, Sample Province, 1000',
    vatRegistered: true,
  },
  serialNo: 'INV-00000001',
  issuedAt: new Date('2026-12-16T03:00:00Z'),
  buyer: { name: 'Juan Peña', address: 'Sample City', tin: '987654321', branchCode: '00000' },
  lines: [
    {
      qty: '2',
      unit: 'pc',
      description: 'Medicine, 500 mg',
      unitPrice: '112',
      priceIncludesVat: true,
      taxType: 'VATABLE',
      discount: '40.00',
      total: '160.00',
    },
    {
      qty: '1',
      unit: 'kg',
      description: 'Rice',
      unitPrice: '1234.5',
      priceIncludesVat: true,
      taxType: 'EXEMPT',
      discount: '0.00',
      total: '1234.50',
    },
  ],
  totals: {
    gross: '1458.50',
    regularDiscount: '0.00',
    specialDiscount: '40.00',
    vatRemoved: '24.00',
    vatableSales: '0.00',
    vatAmount: '0.00',
    vatExemptSales: '1394.50',
    zeroRatedSales: '0.00',
    totalDue: '1394.50',
  },
  claims: [
    {
      title: 'Senior Citizen',
      idType: 'OSCA ID',
      idNumber: 'SC-0001',
      holderName: 'Maria Santos',
      childName: null,
      discount: '40.00',
      vatRemoved: '24.00',
      net: '160.00',
    },
  ],
  eisIds: [{ label: 'VAT-exempt', id: '2026121600000001ABCD1234' }],
  notes: null,
  permitNo: 'AC-000-000000',
  permitDate: new Date('2026-01-05T00:00:00Z'),
  seriesFrom: 'INV-00000001',
  seriesTo: null,
  software: { name: 'EIRS', version: '0.1.0', release: 'test' },
  reprint: false,
  cancelled: false,
};

describe('invoice PDF', () => {
  it('formats amounts as text', () => {
    expect(amount('1234567.5')).toBe('1,234,567.50');
    expect(amount('0')).toBe('0.00');
    expect(amount('-1000.125')).toBe('-1,000.125');
  });

  it('tells the time of issue in Manila, on a 12-hour clock', () => {
    expect(
      ['2026-12-15T16:00:00Z', '2026-12-16T04:00:00Z', '2026-12-16T07:05:00Z'].map((t) =>
        clockTime(new Date(t)),
      ),
    ).toEqual(['12:00 AM', '12:00 PM', '3:05 PM']);
  });

  it('prints what RR 7-2024 asks for', async () => {
    const { pdf, text } = await renderInvoicePdf(sample);
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    const all = text.join('\n');
    for (const needed of [
      'INVOICE',
      'No. INV-00000001',
      'Date: December 16, 2026',
      'Time: 11:00 AM',
      'VAT Reg TIN: 123-456-789-00000',
      'Sold to: Juan Peña',
      'TIN: 987-654-321-00000',
      'VATable Sales',
      'VAT-Exempt Sale',
      'Zero-rated Sale',
      'OSCA ID: SC-0001',
      'Signature:',
      'Approved serial numbers: INV-00000001 to (no upper limit)',
      'EIRS version 0.1.0, release test',
    ]) {
      expect(all).toContain(needed);
    }
    expect(all).not.toContain('REPRINT');
  });

  it('gives the same bytes for the same record, and marks copies', async () => {
    const a = await renderInvoicePdf(sample);
    const b = await renderInvoicePdf(sample);
    expect(a.pdf.equals(b.pdf)).toBe(true);
    const copy = await renderInvoicePdf({ ...sample, reprint: true, cancelled: true });
    expect(copy.text).toContain('REPRINT');
    expect(copy.text).toContain('CANCELLED');
  });

  it('stamps anything made in a test company', async () => {
    const test = await renderInvoicePdf({ ...sample, test: true });
    expect(test.text).toContain('TEST - NOT VALID');
    expect((await renderInvoicePdf(sample)).text).not.toContain('TEST - NOT VALID');
  });

  it('runs to more pages for a long invoice', async () => {
    const lines = Array.from({ length: 120 }, () => sample.lines[0]!);
    const { text } = await renderInvoicePdf({ ...sample, lines });
    const pages = text.filter((s) => / — page \d+ of \d+$/.test(s));
    expect(pages.length).toBeGreaterThan(2);
    expect(pages.at(-1)).toContain(`page ${pages.length} of ${pages.length}`);
  });
});
