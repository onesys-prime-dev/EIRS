/**
 * Invoice and credit memo PDFs (system-design §7.4). The original is drawn once from the issued
 * record, stored outside any web root with its SHA-256, and served only through an authorised
 * request. Later copies are marked REPRINT.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import { decryptField, sha256 } from '@eirs/crypto';
import { invoiceUnchanged, memoUnchanged, type DocumentType, type TenantClient } from '@eirs/db';
import { renderInvoicePdf, renderMemoPdf, type InvoicePdfData } from '@eirs/documents';
import { AppError, DISCOUNT_CATEGORY_NAMES, uuidv7 } from '@eirs/shared';
import { AuditService } from '../../common/audit.service.js';
import { logger } from '../../common/logger.js';
import { CONFIG, type AppConfig } from '../../config.js';
import { MEMO_REASONS } from '../memos/memo.schema.js';
import type { Actor } from './drafts.service.js';

const CLASS_NAMES: Record<string, string> = {
  '01': 'VATable',
  '02': 'zero-rated',
  '03': 'VAT-exempt',
};

interface Stamps {
  reprint: boolean;
  cancelled: boolean;
}

/** A document that has a stored original PDF. */
export interface StoredDocument {
  type: DocumentType;
  id: string;
  issuedAt: Date;
  cancelled: boolean;
  /** False when the record no longer matches what was issued. */
  intact: boolean;
  draw(stamps: Stamps): Promise<Buffer>;
}

const money = (v: { toFixed(places: number): string }) => v.toFixed(2);
const changed = () => new AppError('DOCUMENT_CHANGED');

@Injectable()
export class DocumentsService {
  constructor(
    @Inject(CONFIG) private readonly cfg: AppConfig,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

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
      await this.alert(db, actor, 'content_changed', 'SEV1', `invoice:${id}`, {
        message: `Invoice ${header.serialNo} no longer matches what was issued. Do not use it; contact support.`,
        documentType: 'invoice',
        documentId: id,
      });
    }
    const eisDocuments = await db.eisDocument.findMany({
      where: { documentType: 'invoice', documentId: id },
      orderBy: { transClass: 'asc' },
    });
    const referenced = header.referencesInvoiceId
      ? await db.invoice.findUnique({
          where: { id: header.referencesInvoiceId },
          select: { serialNo: true },
        })
      : null;
    const company = await db.company.findUnique({
      where: { id: actor.companyId },
      select: { sandboxOf: true },
    });
    return {
      header,
      items,
      claims,
      eisDocuments,
      unchanged,
      test: Boolean(company?.sandboxOf),
      additionTo: referenced?.serialNo ?? null,
    };
  }

  /** A credit memo with the invoice it credits; both are checked against their fingerprints. */
  async loadMemo(db: TenantClient, actor: Actor, id: string) {
    const found = await db.memo.findUnique({
      where: { id },
      include: { items: { orderBy: { lineNo: 'asc' } } },
    });
    if (!found || (actor.branchLimit && found.branchId !== actor.branchLimit)) {
      throw new AppError('NOT_FOUND');
    }
    const { items, ...memo } = found;
    const invoice = await this.load(db, actor, memo.invoiceId);
    const own = memoUnchanged(memo, items);
    if (!own) {
      logger.error(
        { event: 'memo_changed', severity: 'SEV1', companyId: actor.companyId, memoId: id },
        'security',
      );
      await this.alert(db, actor, 'content_changed', 'SEV1', `memo:${id}`, {
        message: `Credit memo ${memo.serialNo} no longer matches what was issued. Do not use it; contact support.`,
        documentType: 'memo',
        documentId: id,
      });
    }
    const eisDocuments = await db.eisDocument.findMany({
      where: { documentType: 'memo', documentId: id },
      orderBy: { transClass: 'asc' },
    });
    return { memo, items, invoice, eisDocuments, unchanged: own && invoice.unchanged };
  }

  /** Tells the company, once for each document and kind of damage. */
  private async alert(
    db: TenantClient,
    actor: Actor,
    type: 'content_changed' | 'document_file_damaged',
    severity: 'SEV1' | 'SEV2',
    key: string,
    what: { message: string; documentType: DocumentType; documentId: string },
  ): Promise<void> {
    const { message, ...detail } = what;
    await db.alert.createMany({
      data: [
        {
          id: uuidv7(),
          companyId: actor.companyId,
          type,
          severity,
          message,
          detail,
          dedupeKey: `${type}:${key}`,
          createdAt: new Date(),
        },
      ],
      skipDuplicates: true,
    });
  }

  open(companyId: string, table: string, column: string, rowId: string, value: Uint8Array): string {
    return decryptField(this.cfg.fieldKeys, Buffer.from(value), {
      companyId,
      table,
      column,
      rowId,
    });
  }

  /** The seller and buyer as printed, from the invoice's own snapshot. */
  private parties(
    actor: Actor,
    h: Awaited<ReturnType<DocumentsService['load']>>['header'],
  ): Pick<InvoicePdfData, 'seller' | 'buyer'> {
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
      buyer: {
        name: h.buyerName,
        address: h.buyerAddress,
        tin: h.buyerTinEnc
          ? this.open(actor.companyId, 'invoices', 'buyer_tin', h.id, h.buyerTinEnc)
          : null,
        branchCode: h.buyerBranchCode,
      },
    };
  }

  private pdfData(
    actor: Actor,
    doc: Awaited<ReturnType<DocumentsService['load']>>,
    stamps: { reprint: boolean; cancelled: boolean },
  ): InvoicePdfData {
    const { header: h, items, claims, eisDocuments, additionTo } = doc;
    const { companyId } = actor;
    const claim = (column: string, rowId: string, v: Uint8Array) =>
      this.open(companyId, 'invoice_discount_claims', column, rowId, v);
    const s = money;
    return {
      ...this.parties(actor, h),
      test: doc.test,
      serialNo: h.serialNo,
      issuedAt: h.issuedAt,
      replaces:
        h.replacesManualInvoiceNo && h.replacesManualInvoiceDate
          ? { number: h.replacesManualInvoiceNo, date: h.replacesManualInvoiceDate }
          : null,
      additionTo,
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

  invoiceFile(actor: Actor, doc: Awaited<ReturnType<DocumentsService['load']>>): StoredDocument {
    return {
      type: 'invoice',
      id: doc.header.id,
      intact: doc.unchanged,
      issuedAt: doc.header.issuedAt,
      cancelled: doc.header.status === 'cancelled',
      draw: async (stamps) => {
        if (!doc.unchanged) throw changed();
        return (await renderInvoicePdf(this.pdfData(actor, doc, stamps))).pdf;
      },
    };
  }

  memoFile(actor: Actor, doc: Awaited<ReturnType<DocumentsService['loadMemo']>>): StoredDocument {
    const { memo: m, items, invoice, eisDocuments } = doc;
    return {
      type: 'memo',
      id: m.id,
      intact: doc.unchanged,
      issuedAt: m.issuedAt,
      cancelled: m.status === 'cancelled',
      draw: async (stamps) => {
        if (!doc.unchanged) throw changed();
        const { pdf } = await renderMemoPdf({
          ...this.parties(actor, invoice.header),
          test: invoice.test,
          serialNo: m.serialNo,
          issuedAt: m.issuedAt,
          invoice: { serialNo: invoice.header.serialNo, issuedAt: invoice.header.issuedAt },
          reasonLabel: MEMO_REASONS[m.reasonCode],
          reason: m.reason,
          lines: items.map((l) => ({
            qty: l.qty.toString(),
            unit: l.unit,
            description: l.description,
            total: money(l.lineTotal),
          })),
          totals: {
            regularDiscount: money(m.regularDiscount),
            specialDiscount: money(m.specialDiscount),
            vatableSales: money(m.vatableSales),
            vatAmount: money(m.vatAmount),
            vatExemptSales: money(m.vatExemptSales),
            zeroRatedSales: money(m.zeroRatedSales),
            total: money(m.totalAmount),
          },
          eisIds: eisDocuments.map((e) => ({
            label: CLASS_NAMES[e.transClass] ?? e.transClass,
            id: e.eisUniqueId,
          })),
          permitNo: m.permitNo,
          permitDate: m.permitDate,
          seriesFrom: m.seriesFrom,
          seriesTo: m.seriesTo,
          software: {
            name: this.cfg.softwareName,
            version: m.softwareVersion,
            release: m.softwareRelease,
          },
          ...stamps,
        });
        return pdf;
      },
    };
  }

  /**
   * One download: the first is the original, every later one is marked REPRINT. Audited.
   */
  async download(db: TenantClient, actor: Actor, file: StoredDocument): Promise<Buffer> {
    // Refused before anything is recorded: a download that cannot happen is not in the trail.
    if (!file.intact) throw changed();
    // Stored before the download is recorded: a failed render must not use up the original.
    // It is stored even when this request prints a marked copy.
    const original = await this.original(db, actor, file);
    const action = `${file.type}.pdf`;
    const reprint = await db.$transaction(async (tx) => {
      // Locked so two first downloads cannot both be the original.
      if (file.type === 'invoice') {
        await tx.$queryRaw`SELECT id FROM invoices
          WHERE id = ${file.id} AND company_id = ${actor.companyId} FOR UPDATE`;
      } else {
        await tx.$queryRaw`SELECT id FROM memos
          WHERE id = ${file.id} AND company_id = ${actor.companyId} FOR UPDATE`;
      }
      const earlier = await tx.auditLog.count({ where: { entityId: file.id, action } });
      await this.audit.record(tx, {
        companyId: actor.companyId,
        module: file.type === 'invoice' ? 'invoices' : 'memos',
        action,
        entityType: file.type,
        entityId: file.id,
        after: { copy: earlier > 0 ? 'reprint' : 'original' },
      });
      return earlier > 0;
    });
    return reprint || file.cancelled ? file.draw({ reprint, cancelled: file.cancelled }) : original;
  }

  /** The stored original, made now if it does not exist yet. */
  async original(db: TenantClient, actor: Actor, doc: StoredDocument): Promise<Buffer> {
    const where = { documentType: doc.type, documentId: doc.id, kind: 'pdf' as const };
    const stored = await db.documentFile.findFirst({ where });
    // IDs only in the path: nothing a user typed can reach the file system.
    const relative =
      stored?.path ?? `${actor.companyId}/${doc.issuedAt.getUTCFullYear()}/${doc.id}.pdf`;
    const file = join(this.cfg.documentsDir, relative);
    const fresh = () => doc.draw({ reprint: false, cancelled: false });

    if (stored) {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- IDs only, see above
      const bytes = await readFile(file).catch(() => null);
      if (bytes && sha256(bytes).equals(stored.sha256)) return bytes;
      // Missing or altered: draw it again, and accept it only if it is byte for byte the same.
      const again = await fresh();
      if (!sha256(again).equals(stored.sha256)) {
        logger.error(
          { event: 'document_file_mismatch', severity: 'SEV2', documentId: doc.id },
          'security',
        );
        await this.alert(db, actor, 'document_file_damaged', 'SEV2', doc.id, {
          message: 'A stored PDF no longer matches what was first made. Contact support.',
          documentType: doc.type,
          documentId: doc.id,
        });
        throw new AppError(
          'DOCUMENT_CHANGED',
          undefined,
          'The stored PDF is damaged. Contact support.',
        );
      }
      await writeSafely(file, again);
      return again;
    }

    const pdf = await fresh();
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
