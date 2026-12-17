/**
 * Second approval (SEC-AZ, threat-models/step-6 residual risk). When a company turns it on, three
 * actions are held until another person approves them: saving BIR keys, switching the BIR
 * environment, and issuing a credit memo from the screens. Turning the setting off is held too.
 * The held request keeps its content as an encrypted field (it can contain BIR keys); the list
 * shows only a plain summary. The person who asked cannot approve, in code and in the database.
 */
import { Inject, Injectable } from '@nestjs/common';
import { decryptField, encryptField } from '@eirs/crypto';
import type { PrismaClient } from '@eirs/db';
import { AppError, ROLES, uuidv7, type Permission } from '@eirs/shared';
import { AuditService } from '../../common/audit.service.js';
import { auth, companyId } from '../../common/context.js';
import { TenantDb } from '../../common/tenant-db.js';
import { CONFIG, PRISMA, type AppConfig } from '../../config.js';
import {
  BirSettingsService,
  CredentialBody,
  EnvironmentBody,
} from '../bir/bir-settings.service.js';
import { MemoService } from '../memos/memo.service.js';
import { MemoBody } from '../memos/memo.schema.js';
import { z } from 'zod';

export type ChangeKind = 'bir_credentials' | 'bir_environment' | 'credit_memo' | 'approval_off';

const TTL_MS = 7 * 24 * 3600_000;
const MAX_PENDING = 20;
const TABLE = 'pending_changes';

const NEEDS: Record<ChangeKind, Permission> = {
  bir_credentials: 'bir.manage',
  bir_environment: 'bir.manage',
  approval_off: 'bir.manage',
  credit_memo: 'memo.issue',
};

const MemoPayload = z.object({ invoiceId: z.uuid(), body: MemoBody });

export interface Held {
  pending: true;
  approvalId: string;
}

@Injectable()
export class ApprovalsService {
  constructor(
    @Inject(TenantDb) private readonly tdb: TenantDb,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(CONFIG) private readonly cfg: AppConfig,
    @Inject(BirSettingsService) private readonly settings: BirSettingsService,
    @Inject(MemoService) private readonly memos: MemoService,
    @Inject(PRISMA) private readonly prisma: PrismaClient,
  ) {}

  async required(): Promise<boolean> {
    const c = await this.tdb.get().company.findUniqueOrThrow({
      where: { id: companyId() },
      select: { requireSecondApproval: true },
    });
    return c.requireSecondApproval;
  }

  /** Runs the action now, or holds it when the company wants a second approval. */
  async guarded<T>(
    kind: ChangeKind,
    summary: string,
    payload: unknown,
    run: () => Promise<T>,
  ): Promise<T | Held> {
    if (!(await this.required())) return run();
    return { pending: true, approvalId: await this.hold(kind, summary, payload) };
  }

  private async hold(kind: ChangeKind, summary: string, payload: unknown): Promise<string> {
    const db = this.tdb.get();
    const me = auth().user.id;
    const open = await db.pendingChange.count({
      where: { status: 'pending', expiresAt: { gt: new Date() } },
    });
    if (open >= MAX_PENDING) {
      throw new AppError('CONFLICT', undefined, 'Too many changes are waiting. Decide some first.');
    }
    const id = uuidv7();
    const now = new Date();
    await db.$transaction(async (tx) => {
      await tx.pendingChange.create({
        data: {
          id,
          companyId: companyId(),
          kind,
          summary: summary.slice(0, 255),
          payloadEnc: encryptField(this.cfg.fieldKeys, JSON.stringify(payload), {
            companyId: companyId(),
            table: TABLE,
            column: 'payload_enc',
            rowId: id,
          }),
          requestedBy: me,
          requestedAt: now,
          expiresAt: new Date(now.getTime() + TTL_MS),
        },
      });
      await this.audit.record(tx, {
        companyId: companyId(),
        module: 'approval',
        action: 'approval.requested',
        entityType: 'pending_change',
        entityId: id,
        after: { kind, summary },
      });
    });
    return id;
  }

  async list() {
    const db = this.tdb.get();
    const a = auth();
    const rows = await db.pendingChange.findMany({
      orderBy: { requestedAt: 'desc' },
      take: 50,
    });
    const names = new Map(
      (
        await this.prisma.user.findMany({
          where: {
            id: {
              in: [...new Set(rows.flatMap((r) => [r.requestedBy, r.decidedBy ?? r.requestedBy]))],
            },
          },
          select: { id: true, name: true },
        })
      ).map((u) => [u.id, u.name]),
    );
    const now = Date.now();
    return {
      required: await this.required(),
      items: rows.map((r) => {
        const expired = r.status === 'pending' && r.expiresAt.getTime() <= now;
        return {
          id: r.id,
          kind: r.kind,
          summary: r.summary,
          status: expired ? ('expired' as const) : r.status,
          requestedBy: names.get(r.requestedBy) ?? '—',
          requestedAt: r.requestedAt,
          expiresAt: r.expiresAt,
          decidedBy: r.decidedBy ? (names.get(r.decidedBy) ?? '—') : null,
          decidedAt: r.decidedAt,
          note: r.decisionNote,
          mine: r.requestedBy === a.user.id,
          canApprove:
            r.status === 'pending' &&
            !expired &&
            r.requestedBy !== a.user.id &&
            a.permissions.has(NEEDS[r.kind]),
        };
      }),
    };
  }

  async approve(id: string): Promise<unknown> {
    const a = auth();
    const db = this.tdb.get();
    const row = await db.pendingChange.findUnique({ where: { id } });
    if (!row) throw new AppError('NOT_FOUND');
    if (!a.permissions.has(NEEDS[row.kind])) throw new AppError('PERMISSION_DENIED');
    if (row.requestedBy === a.user.id) {
      throw new AppError(
        'PERMISSION_DENIED',
        undefined,
        'Another person has to approve your request.',
      );
    }
    if (row.status !== 'pending' || row.expiresAt.getTime() <= Date.now()) {
      throw new AppError('CONFLICT', undefined, 'This request is no longer waiting.');
    }
    // Claim it first, so two approvers cannot both run it.
    const claimed = await db.$transaction(async (tx) => {
      const r = await tx.pendingChange.updateMany({
        where: { id, status: 'pending' },
        data: { status: 'approved', decidedBy: a.user.id, decidedAt: new Date() },
      });
      if (r.count === 1) {
        await this.audit.record(tx, {
          companyId: companyId(),
          module: 'approval',
          action: 'approval.approved',
          entityType: 'pending_change',
          entityId: id,
          after: { kind: row.kind, requestedBy: row.requestedBy },
        });
      }
      return r.count === 1;
    });
    if (!claimed) throw new AppError('CONFLICT', undefined, 'This request is no longer waiting.');
    try {
      return await this.execute(row.kind, row.requestedBy, this.open(row));
    } catch (e) {
      const note = (e instanceof Error ? e.message : 'It failed.').slice(0, 500);
      await db.$transaction(async (tx) => {
        await tx.pendingChange.updateMany({
          where: { id },
          data: { status: 'failed', decisionNote: note },
        });
        await this.audit.record(tx, {
          companyId: companyId(),
          module: 'approval',
          action: 'approval.failed',
          entityType: 'pending_change',
          entityId: id,
          after: { kind: row.kind },
        });
      });
      throw e;
    }
  }

  /** Rejects it, or withdraws it when the person who asked does this. */
  async reject(id: string, note: string | undefined): Promise<void> {
    const a = auth();
    const db = this.tdb.get();
    const row = await db.pendingChange.findUnique({ where: { id } });
    if (!row) throw new AppError('NOT_FOUND');
    if (row.requestedBy !== a.user.id && !a.permissions.has(NEEDS[row.kind])) {
      throw new AppError('PERMISSION_DENIED');
    }
    await db.$transaction(async (tx) => {
      const r = await tx.pendingChange.updateMany({
        where: { id, status: 'pending' },
        data: {
          status: 'rejected',
          decidedBy: a.user.id,
          decidedAt: new Date(),
          decisionNote: note?.slice(0, 500) ?? null,
        },
      });
      if (r.count !== 1) {
        throw new AppError('CONFLICT', undefined, 'This request is no longer waiting.');
      }
      await this.audit.record(tx, {
        companyId: companyId(),
        module: 'approval',
        action: row.requestedBy === a.user.id ? 'approval.withdrawn' : 'approval.rejected',
        entityType: 'pending_change',
        entityId: id,
        after: { kind: row.kind },
      });
    });
  }

  /** Turning it on takes effect at once. It needs two people able to approve. */
  async setRequired(required: boolean): Promise<{ required: boolean } | Held> {
    const db = this.tdb.get();
    const current = await this.required();
    if (current === required) return { required };
    if (!required) {
      return this.guarded('approval_off', 'Turn off second approval', {}, () => this.turnOff());
    }
    const codes = ROLES.filter(
      (r) => r.scope === 'company' && r.permissions.includes('bir.manage'),
    ).map((r) => r.code);
    const people = await db.userMembership.count({
      where: {
        status: 'active',
        role: { code: { in: codes } },
        user: { status: 'active' },
      },
    });
    if (people < 2) {
      throw new AppError(
        'VALIDATION_FAILED',
        'required',
        'Add a second administrator first, or nobody could approve.',
      );
    }
    await db.$transaction(async (tx) => {
      await tx.company.update({
        where: { id: companyId() },
        data: { requireSecondApproval: true, updatedBy: auth().user.id },
      });
      await this.audit.record(tx, {
        companyId: companyId(),
        module: 'approval',
        action: 'approval.turned_on',
        entityType: 'company',
        entityId: companyId(),
      });
    });
    return { required: true };
  }

  private async turnOff() {
    const db = this.tdb.get();
    await db.$transaction(async (tx) => {
      await tx.company.update({
        where: { id: companyId() },
        data: { requireSecondApproval: false, updatedBy: auth().user.id },
      });
      await this.audit.record(tx, {
        companyId: companyId(),
        module: 'approval',
        action: 'approval.turned_off',
        entityType: 'company',
        entityId: companyId(),
      });
    });
    return { required: false };
  }

  private open(row: { id: string; payloadEnc: Uint8Array }): unknown {
    return JSON.parse(
      decryptField(this.cfg.fieldKeys, row.payloadEnc, {
        companyId: companyId(),
        table: TABLE,
        column: 'payload_enc',
        rowId: row.id,
      }),
    );
  }

  private async execute(kind: ChangeKind, requestedBy: string, payload: unknown): Promise<unknown> {
    const a = auth();
    switch (kind) {
      case 'bir_credentials':
        return this.settings.saveCredentials(CredentialBody.parse(payload), requestedBy);
      case 'bir_environment':
        return this.settings.switchEnvironment(EnvironmentBody.parse(payload), requestedBy);
      case 'approval_off':
        return this.turnOff();
      case 'credit_memo': {
        const p = MemoPayload.parse(payload);
        const memoId = await this.memos.issue(
          this.tdb.get(),
          { companyId: companyId(), userId: a.user.id, branchLimit: a.branchId },
          p.invoiceId,
          p.body,
        );
        return { memoId };
      }
    }
  }
}
