/**
 * The alerts about one e-document ("BIR rejected a document", "setup problem", "could not be
 * sent"). They end when the problem does: BIR takes the document, the invoice or memo is
 * cancelled, or a newer failure of the same document replaces them.
 */
import type { Prisma } from './generated/client.js';

/** The plain client, a transaction, or the company-scoped client. */
interface AlertWriter {
  alert: { updateMany(args: Prisma.AlertUpdateManyArgs): PromiseLike<unknown> };
}

/** Types raised with a dedupe key of `type:eisDocumentId:attempt`. */
const DOCUMENT_ALERT_TYPES = ['bir_rejected', 'bir_setup_problem', 'document_unsendable'] as const;

export async function resolveDocumentAlerts(
  db: AlertWriter,
  companyId: string,
  eisDocumentIds: readonly string[],
  now: Date,
): Promise<void> {
  if (eisDocumentIds.length === 0) return;
  await db.alert.updateMany({
    where: {
      companyId,
      resolvedAt: null,
      OR: eisDocumentIds.flatMap((id) =>
        DOCUMENT_ALERT_TYPES.map((type) => ({ dedupeKey: { startsWith: `${type}:${id}:` } })),
      ),
    },
    data: { resolvedAt: now },
  });
}
