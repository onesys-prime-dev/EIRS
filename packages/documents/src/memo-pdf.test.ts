import { describe, expect, it } from 'vitest';
import { renderMemoPdf, type MemoPdfData } from './index.js';

const sample: MemoPdfData = {
  seller: {
    registeredName: 'Sample Trading Corporation',
    tradeName: null,
    businessStyle: null,
    tin: '123456789',
    branchCode: '00000',
    address: '1 Sample St., Sample City',
    vatRegistered: true,
  },
  buyer: { name: 'Juan Peña', address: 'Sample City', tin: null, branchCode: null },
  serialNo: 'CM-000001',
  issuedAt: new Date('2026-12-16T03:00:00Z'),
  invoice: { serialNo: 'INV-00000001', issuedAt: new Date('2026-12-10T03:00:00Z') },
  reasonLabel: 'Goods returned',
  reason: 'Damaged box',
  lines: [{ qty: '0', unit: 'pc', description: 'Price adjustment line', total: '56.00' }],
  totals: {
    regularDiscount: '0.00',
    specialDiscount: '0.00',
    vatableSales: '50.00',
    vatAmount: '6.00',
    vatExemptSales: '0.00',
    zeroRatedSales: '0.00',
    total: '56.00',
  },
  eisIds: [{ label: 'VATable', id: '2026121600000001ABCD1234' }],
  permitNo: null,
  permitDate: null,
  seriesFrom: 'CM-000001',
  seriesTo: null,
  software: { name: 'EIRS', version: '0.1.0', release: 'test' },
  reprint: false,
  cancelled: false,
};

describe('credit memo PDF', () => {
  it('names the invoice and says it is not valid for input tax', async () => {
    const { pdf, text } = await renderMemoPdf(sample);
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    const all = text.join('\n');
    for (const needed of [
      'CREDIT MEMO',
      'No. CM-000001',
      'Credit to Invoice No. INV-00000001',
      'Reason: Goods returned. Damaged box',
      'TOTAL CREDIT (PHP)',
      'THIS DOCUMENT IS NOT VALID FOR CLAIM OF INPUT TAX',
    ]) {
      expect(all).toContain(needed);
    }
  });

  it('gives the same bytes for the same record, and marks copies', async () => {
    const a = await renderMemoPdf(sample);
    expect((await renderMemoPdf(sample)).pdf.equals(a.pdf)).toBe(true);
    const copy = await renderMemoPdf({ ...sample, reprint: true, cancelled: true });
    expect(copy.text).toContain('REPRINT');
    expect(copy.text).toContain('CANCELLED');
  });
});
