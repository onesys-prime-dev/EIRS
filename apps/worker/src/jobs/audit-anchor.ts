import { appendFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  createAnchor,
  PLATFORM_KEY,
  raiseChainAlert,
  verifyChain,
  type AnchorRecord,
  type PrismaClient,
} from '@eirs/db';
import type { WorkerConfig } from '../config.js';
import type { ChainProblem } from './audit-verify.js';

export interface AnchorRun {
  file: string;
  anchors: AnchorRecord[];
  /** Chains not signed because they failed the check (SEV-1). */
  problems: ChainProblem[];
}

/**
 * audit-anchor (daily 00:30 PHT; SEC-AL-3): checks each chain, then signs its head with Ed25519
 * and writes the signed heads to a file outside the database, one JSON line each. A broken chain
 * is never signed: that would make the tampering look approved. Mode B copies the folder to
 * write-once storage in the Philippines; Mode A to the client's backup location. Chains with no
 * entries are skipped. Safe to run twice: a second run adds a second, equally valid anchor.
 */
export async function runAuditAnchor(
  db: PrismaClient,
  cfg: WorkerConfig,
  opts: { keys?: string[]; now?: Date } = {},
): Promise<AnchorRun> {
  const heads = await db.auditChainHead.findMany({
    where: opts.keys ? { companyKey: { in: opts.keys } } : {},
    select: { companyKey: true },
    orderBy: { companyKey: 'asc' },
  });
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- folder from the operator's settings
  await mkdir(cfg.anchorDir, { recursive: true, mode: 0o700 });
  const day = (opts.now ?? new Date()).toISOString().slice(0, 10);
  const file = join(cfg.anchorDir, `anchors-${day}.jsonl`);
  const anchors: AnchorRecord[] = [];
  const problems: ChainProblem[] = [];
  for (const { companyKey } of heads) {
    const check = await verifyChain(db, companyKey === PLATFORM_KEY ? null : companyKey);
    if (!check.ok) {
      problems.push({ companyKey, reason: check.reason ?? 'chain broken', at: check.brokenAt });
      await raiseChainAlert(db, companyKey, check.brokenAt, opts.now ?? new Date());
      continue;
    }
    const a = await createAnchor(db, companyKey, cfg.anchorKey, `file:anchors-${day}.jsonl`);
    if (!a) continue;
    anchors.push(a);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- file name built from the date only
    await appendFile(file, `${JSON.stringify(a)}\n`, { mode: 0o600 });
  }
  return { file, anchors, problems };
}
