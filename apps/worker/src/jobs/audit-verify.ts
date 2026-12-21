import {
  raiseChainAlert,
  verifyAnchor,
  verifyChain,
  PLATFORM_KEY,
  type PrismaClient,
} from '@eirs/db';
import type { WorkerConfig } from '../config.js';

export interface ChainProblem {
  companyKey: string;
  reason: string;
  at?: string;
}

/**
 * audit-verify (daily 01:30 PHT, and on demand; SEC-AL-2, AL-3): recomputes every chain, then
 * checks the latest anchor of each: its signature, and that the row it names still has the same
 * hash. The second check catches a chain rebuilt by someone with full database rights. Each chain
 * that fails either check gets a SEV-1 alert.
 */
export async function runAuditVerify(
  db: PrismaClient,
  cfg: WorkerConfig,
  opts: { keys?: string[] } = {},
): Promise<{ checked: number; problems: ChainProblem[] }> {
  const heads = await db.auditChainHead.findMany({
    where: opts.keys ? { companyKey: { in: opts.keys } } : {},
    select: { companyKey: true },
  });
  const problems: ChainProblem[] = [];
  for (const { companyKey } of heads) {
    const r = await verifyChain(db, companyKey === PLATFORM_KEY ? null : companyKey);
    if (!r.ok) problems.push({ companyKey, reason: r.reason ?? 'chain broken', at: r.brokenAt });

    const anchor = await db.auditAnchor.findFirst({
      where: { companyKey },
      orderBy: { anchoredAt: 'desc' },
    });
    if (!anchor) continue;
    const record = {
      id: anchor.id,
      companyKey,
      seq: anchor.seq.toString(),
      rowHash: Buffer.from(anchor.rowHash).toString('hex'),
      anchoredAt: anchor.anchoredAt.toISOString(),
      keyId: anchor.keyId,
      signature: Buffer.from(anchor.signature).toString('base64'),
    };
    if (anchor.keyId === cfg.anchorKey.id && !verifyAnchor(record, cfg.anchorKey.publicKey)) {
      problems.push({ companyKey, reason: 'anchor signature not valid', at: record.seq });
      continue;
    }
    const row = await db.auditLog.findUnique({
      where: { companyKey_seq: { companyKey, seq: anchor.seq } },
      select: { rowHash: true },
    });
    if (!row || !Buffer.from(row.rowHash).equals(Buffer.from(anchor.rowHash))) {
      problems.push({ companyKey, reason: 'row differs from the signed anchor', at: record.seq });
    }
  }
  for (const x of problems) await raiseChainAlert(db, x.companyKey, x.at, new Date());
  return { checked: heads.length, problems };
}
