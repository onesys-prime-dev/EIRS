/** A report's rows, totals and headings, for the screens, their files and the full export. */
import type { KeyRing } from '@eirs/crypto';
import type { PrismaClient, TenantClient } from '@eirs/db';
import { tin, type ReportData } from '@eirs/documents';
import { AppError, Dec, Money } from '@eirs/shared';
import { manilaStamp, type ReportDef, type ReportParams } from './definitions.js';

export interface ReportSource {
  db: TenantClient;
  base: PrismaClient;
  companyId: string;
  keys: KeyRing;
  generatedBy: string;
  software: ReportData['software'];
}

export async function buildReport(
  s: ReportSource,
  def: ReportDef,
  p: ReportParams,
  limit: number,
): Promise<ReportData> {
  const company = await s.db.company.findUniqueOrThrow({ where: { id: s.companyId } });
  const branches = new Map((await s.db.branch.findMany()).map((b) => [b.id, b.name]));
  if (p.branchId && !branches.has(p.branchId)) throw new AppError('NOT_FOUND', 'branchId');
  const rows = await def.load(
    { db: s.db, base: s.base, companyId: company.id, keys: s.keys, limit, branches },
    p,
  );
  if (rows.length > limit) {
    throw new AppError(
      'VALIDATION_FAILED',
      'to',
      `More than ${limit} rows. Choose a shorter period or one branch.`,
    );
  }
  const totals: Record<string, string> = {};
  for (const c of def.columns) {
    if (!c.total) continue;
    const sum = rows.reduce((n, r) => n.plus(r[c.key] || '0'), new Dec(0));
    totals[c.key] = c.type === 'money' ? Money.round(sum).toString() : sum.toString();
  }
  const first = def.columns[0]!.key;
  return {
    title: def.title,
    company: { name: company.registeredName, tin: tin(company.tin, company.headOfficeBranchCode) },
    branch: p.branchId ? branches.get(p.branchId)! : 'All branches',
    period: def.dated ? `${p.from} to ${p.to}` : null,
    generatedAt: manilaStamp(new Date()),
    generatedBy: s.generatedBy,
    columns: def.columns,
    rows,
    totals: rows.length && Object.keys(totals).length ? { ...totals, [first]: 'Total' } : null,
    notes: def.notes,
    software: s.software,
  };
}
