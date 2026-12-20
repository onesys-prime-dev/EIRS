import { Inject, Injectable } from '@nestjs/common';
import type { PrismaClient } from '@eirs/db';
import { ROLES, type Permission } from '@eirs/shared';
import { PRISMA } from '../config.js';
import { LicenseService } from './license.service.js';

export interface Membership {
  companyId: string;
  roleCode: string;
  branchId: string | null;
  permissions: ReadonlySet<Permission>;
  accessMode: 'active' | 'read_only' | 'closed';
  /** Set when the access comes from an approved support grant, not from a membership. */
  supportGrantId?: string;
}

/**
 * What our staff may do inside a client company while a support grant is open: what an auditor
 * may do, except the full data export (a copy of the client's data is not part of support).
 * system-design §5.3.
 */
const SUPPORT_PERMISSIONS: ReadonlySet<Permission> = new Set(
  ROLES.find((r) => r.code === 'auditor')!.permissions.filter((p) => p !== 'export.full'),
);

/** Loads a user's role and permissions in a company from the seeded tables (SEC-AZ-2). */
@Injectable()
export class AccessService {
  constructor(
    @Inject(PRISMA) private readonly db: PrismaClient,
    @Inject(LicenseService) private readonly licenses: LicenseService,
  ) {}

  /**
   * `viaGrant`: also accept an open support grant when the user has no membership. Only the
   * request guard asks for this, so a grant can never be used to pick a company on the
   * "choose company" path.
   */
  async membership(
    userId: string,
    companyId: string,
    opts: { viaGrant?: boolean } = {},
  ): Promise<Membership | null> {
    const m = await this.db.userMembership.findUnique({
      where: { userId_companyId: { userId, companyId } },
      include: {
        company: { select: { accessMode: true } },
        role: { include: { permissions: { include: { permission: true } } } },
      },
    });
    if (m) {
      if (m.status !== 'active') return null;
      return {
        companyId,
        roleCode: m.role.code,
        branchId: m.branchId,
        permissions: new Set(m.role.permissions.map((rp) => rp.permission.code as Permission)),
        accessMode: await this.licenses.accessMode(m.company.accessMode),
      };
    }
    return opts.viaGrant ? this.viaGrant(userId, companyId) : null;
  }

  /** The platform role of a staff member with its permissions (platform-scope roles only). */
  async platformRole(
    roleId: string,
  ): Promise<{ roleCode: string; permissions: ReadonlySet<Permission> } | null> {
    const role = await this.db.role.findUnique({
      where: { id: roleId },
      include: { permissions: { include: { permission: true } } },
    });
    if (!role || role.scope !== 'platform') return null;
    return {
      roleCode: role.code,
      permissions: new Set(role.permissions.map((rp) => rp.permission.code as Permission)),
    };
  }

  /** The open grant of this staff member for this company, if there is one right now. */
  async openGrant(userId: string, companyId: string) {
    const now = new Date();
    return this.db.supportGrant.findFirst({
      where: {
        staffUserId: userId,
        companyId,
        approvedBy: { not: null },
        revokedAt: null,
        startsAt: { lte: now },
        endsAt: { gt: now },
      },
      orderBy: { endsAt: 'desc' },
    });
  }

  private async viaGrant(userId: string, companyId: string): Promise<Membership | null> {
    const user = await this.db.user.findUnique({ where: { id: userId } });
    if (!user?.isPlatformStaff || user.status !== 'active') return null;
    const grant = await this.openGrant(userId, companyId);
    if (!grant) return null;
    const company = await this.db.company.findUnique({
      where: { id: companyId },
      select: { accessMode: true },
    });
    if (!company) return null;
    return {
      companyId,
      roleCode: 'auditor',
      branchId: null,
      permissions: SUPPORT_PERMISSIONS,
      accessMode: await this.licenses.accessMode(company.accessMode),
      supportGrantId: grant.id,
    };
  }
}
