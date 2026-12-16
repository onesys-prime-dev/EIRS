/**
 * Invoice PDFs (system-design §7.4). The original is drawn once from the issued record, stored
 * outside any web root with its SHA-256, and served only through an authorised request. Later
 * copies are marked REPRINT.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import { decryptField, sha256 } from '@eirs/crypto';
import { invoiceUnchanged, type TenantClient } from '@eirs/db';
import { renderInvoicePdf, type InvoicePdfData } from '@eirs/documents';
import { AppError, DISCOUNT_CATEGORY_NAMES, uuidv7 } from '@eirs/shared';
import { logger } from '../../common/logger.js';
import { CONFIG, type AppConfig } from '../../config.js';
import type { Actor } from './drafts.service.js';

const CLASS_NAMES: Record<string, string> = {
  '01': 'VATable',
  '02': 'zero-rated',
  '03': 'VAT-exempt',
};

@Injectable()
export class DocumentsService {
  constructor(@Inject(CONFIG) private readonly cfg: AppConfig) {}

  /**
   * The invoice with its lines, claims and e-documents, after checking that it still matches its
   * fingerprint (SEC-IN-4). A changed record is never printed or shown as genuine.
   */
  async load(db: TenantClient, actor: Actor, id: string) {
    const invoice = await db.invoice.findUnique({
      where: { id },
      include: {
        items: { orderBy: { lineNo: 'asc' } },
        claims: { orderBy: { claimNo: 'asc' } },
      },
    });
    if (!invoice || (actor.branchLimit && invoice.branchId !== actor.branchLimit)) {
      throw new AppError('NOT_FOUND');
    }
    const { items, claims, ...header } = invoice;
    const unchanged = invoiceUnchanged(header, items, claims);
    if (!unchanged) {
      logger.error(
        { event: 'invoice_changed', severity: 'SEV1', companyId: actor.companyId, invoiceId: id },
        'security',
      );
    }
    const eisDocuments = await db.eisDocument.findMany({
      where: { documentType: 'invoice', documentId: id },
      orderBy: { transClass: 'asc' },
    });
    return { header, items, claims, eisDocuments, unchanged };
  }

  open(companyId: string, table: string, column: string, rowId: string, value: Uint8Array): string {
    return decryptField(this.cfg.fieldKeys, Buffer.from(value), {
      companyId,
      table,
      column,
      rowId,
    });
  }

  private pdfData(
    actor: Actor,
    doc: Awaited<ReturnType<DocumentsService['load']>>,
    stamps: { reprint: boolean; cancelled: boolean },
  ): InvoicePdfData {
    const { header: h, items, claims, eisDocuments } = doc;
    const { companyId } = actor;
    const claim = (column: string, rowId: string, v: Uint8Array) =>
      this.open(companyId, 'invoice_discount_claims', column, rowId, v);
    const s = (v: { toFixed(places: number): string }) => v.toFixed(2);
    return {
      seller: {
        registeredName: h.sellerRegisteredName,
        tradeName: h.sellerTradeName,
        businessStyle: h.sellerBusinessStyle,
        tin: h.sellerTin,
        branchCode: h.sellerBranchCode,
        address: h.sellerAddress,
        vatRegistered: h.sellerVatRegistered,
      },
      serialNo: h.serialNo,
      issuedAt: h.issuedAt,
      buyer: {
        name: h.buyerName,
        address: h.buyerAddress,
        tin: h.buyerTinEnc
          ? this.open(companyId, 'invoices', 'buyer_tin', h.id, h.buyerTinEnc)
          : null,
        branchCode: h.buyerBranchCode,
      },
      lines: items.map((l) => ({
        qty: l.qty.toString(),
        unit: l.unit,
        description: l.description,
        unitPrice: l.unitPrice.toString(),
        priceIncludesVat: l.priceIncludesVat,
        taxType: l.taxType,
        discount: s(l.lineDiscount.plus(l.specialDiscount)),
        total: s(l.lineTotal),
      })),
      totals: {
        gross: s(h.grossAmount),
        regularDiscount: s(h.regularDiscount),
        specialDiscount: s(h.specialDiscount),
        vatRemoved: s(h.vatRemoved),
        vatableSales: s(h.vatableSales),
        vatAmount: s(h.vatAmount),
        vatExemptSales: s(h.vatExemptSales),
        zeroRatedSales: s(h.zeroRatedSales),
        totalDue: s(h.totalAmountDue),
      },
      claims: claims.map((c) => ({
        title: DISCOUNT_CATEGORY_NAMES[c.category],
        idType: c.idType,
        idNumber: claim('id_number', c.id, c.idNumberEnc),
        holderName: claim('holder_name', c.id, c.holderNameEnc),
        childName: c.childNameEnc ? claim('child_name', c.id, c.childNameEnc) : null,
        discount: s(c.discountAmount),
        vatRemoved: s(c.vatRemoved),
        net: s(c.netAmount),
      })),
      eisIds: eisDocuments.map((e) => ({
        label: CLASS_NAMES[e.transClass] ?? e.transClass,
        id: e.eisUniqueId,
      })),
      notes: h.notes,
      permitNo: h.permitNo,
      permitDate: h.permitDate,
      seriesFrom: h.seriesFrom,
      seriesTo: h.seriesTo,
      software: {
        name: this.cfg.softwareName,
        version: h.softwareVersion,
        release: h.softwareRelease,
      },
      ...stamps,
    };
  }

  async render(
    actor: Actor,
    doc: Awaited<ReturnType<DocumentsService['load']>>,
    stamps: { reprint: boolean; cancelled: boolean },
  ): Promise<Buffer> {
    if (!doc.unchanged) {
      throw new AppError(
        'INTERNAL',
        undefined,
        'This invoice record does not match what was issued. Contact support.',
      );
    }
    return (await renderInvoicePdf(this.pdfData(actor, doc, stamps))).pdf;
  }

  /** The stored original, made now if it does not exist yet. */
  async original(
    db: TenantClient,
    actor: Actor,
    doc: Awaited<ReturnType<DocumentsService['load']>>,
  ): Promise<Buffer> {
    const { header } = doc;
    const where = { documentType: 'invoice' as const, documentId: header.id, kind: 'pdf' as const };
    const stored = await db.documentFile.findFirst({ where });
    // IDs only in the path: nothing a user typed can reach the file system.
    const relative =
      stored?.path ?? `${actor.companyId}/${header.issuedAt.getUTCFullYear()}/${header.id}.pdf`;
    const file = join(this.cfg.documentsDir, relative);

    if (stored) {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- IDs only, see above
      const bytes = await readFile(file).catch(() => null);
      if (bytes && sha256(bytes).equals(stored.sha256)) return bytes;
      // Missing or altered: draw it again, and accept it only if it is byte for byte the same.
      const again = await this.render(actor, doc, { reprint: false, cancelled: false });
      if (!sha256(again).equals(stored.sha256)) {
        logger.error(
          { event: 'document_file_mismatch', severity: 'SEV2', invoiceId: header.id },
          'security',
        );
        throw new AppError('INTERNAL', undefined, 'The stored PDF is damaged. Contact support.');
      }
      await writeSafely(file, again);
      return again;
    }

    const pdf = await this.render(actor, doc, { reprint: false, cancelled: false });
    await writeSafely(file, pdf);
    try {
      await db.documentFile.create({
        data: {
          id: uuidv7(),
          companyId: actor.companyId,
          ...where,
          path: relative,
          sha256: sha256(pdf),
          size: pdf.length,
          softwareVersion: this.cfg.softwareVersion,
          generatedAt: new Date(),
        },
      });
    } catch (e) {
      // Another request stored it a moment earlier; the bytes are the same.
      if ((e as { code?: string }).code !== 'P2002') throw e;
    }
    return pdf;
  }
}

/** Writes through a temporary file so a reader never sees half a PDF. */
async function writeSafely(file: string, bytes: Buffer): Promise<void> {
  const temp = `${file}.${uuidv7()}.tmp`;
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- IDs only
  await mkdir(dirname(file), { recursive: true });
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  await writeFile(temp, bytes, { mode: 0o600 });
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  await rename(temp, file);
}
