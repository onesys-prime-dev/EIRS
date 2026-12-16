import { Injectable } from '@nestjs/common';
import { appendAudit, type AuditEntry, type RawDb } from '@eirs/db';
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
}
