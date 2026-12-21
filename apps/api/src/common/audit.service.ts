import { Injectable } from '@nestjs/common';
import { appendAudit, type AuditEntry, type PrismaClient, type RawDb } from '@eirs/db';
import { actor } from './context.js';

/** Writes audit records for the current request, inside the caller's transaction (SEC-AL-1). */
@Injectable()
export class AuditService {
  record(
    tx: RawDb,
    e: Omit<
      AuditEntry,
      'actorType' | 'actorId' | 'actorName' | 'roleCode' | 'ip' | 'userAgent' | 'requestId'
    > &
      Partial<Pick<AuditEntry, 'actorId' | 'actorName'>>,
  ) {
    const a = actor();
    return appendAudit(tx, {
      ...a,
      ...e,
      actorId: e.actorId ?? a.actorId,
      actorName: e.actorName ?? a.actorName,
    });
  }

  /**
   * An account event (sign-in, failed sign-in, lock, sign-out, a password or two-step change)
   * belongs to no company, so it goes to the platform chain, and is copied into the chain of every
   * company the account actively belongs to, where that company's administrator can see it
   * (specifications 9.5). One transaction per chain, so chains are never locked together.
   */
  async account(
    db: PrismaClient,
    action: string,
    userId: string | null,
    after: Record<string, unknown> | null = null,
  ): Promise<void> {
    const user = userId
      ? await db.user.findUnique({ where: { id: userId }, select: { name: true, email: true } })
      : null;
    const chains: (string | null)[] = [null];
    if (userId) {
      const memberships = await db.userMembership.findMany({
        where: { userId, status: 'active', company: { sandboxOf: null } },
        select: { companyId: true },
        orderBy: { companyId: 'asc' },
      });
      chains.push(...memberships.map((m) => m.companyId));
    }
    for (const companyId of chains) {
      await db.$transaction((tx) =>
        this.record(tx, {
          companyId,
          module: 'auth',
          action,
          entityType: 'user',
          entityId: userId,
          actorId: userId,
          actorName: user ? `${user.name} <${user.email}>` : 'anonymous',
          after,
        }),
      );
    }
  }
}
