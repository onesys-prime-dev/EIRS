import { Inject, Injectable } from '@nestjs/common';
import type { PrismaClient } from '@eirs/db';
import type { Permission } from '@eirs/shared';
import { PRISMA } from '../config.js';
import { LicenseService } from './license.service.js';

export interface Membership {
  companyId: string;
  roleCode: string;
  branchId: string | null;
  permissions: ReadonlySet<Permission>;
  accessMode: 'active' | 'read_only' | 'closed';
}

/** Loads a user's role and permissions in a company from the seeded tables (SEC-AZ-2). */
@Injectable()
export class AccessService {
  constructor(
    @Inject(PRISMA) private readonly db: PrismaClient,
    @Inject(LicenseService) private readonly licenses: LicenseService,
  ) {}

  async membership(userId: string, companyId: string): Promise<Membership | null> {
    const m = await this.db.userMembership.findUnique({
      where: { userId_companyId: { userId, companyId } },
      include: {
        company: { select: { accessMode: true } },
        role: { include: { permissions: { include: { permission: true } } } },
      },
    });
    if (!m || m.status !== 'active') return null;
    return {
      companyId,
      roleCode: m.role.code,
      branchId: m.branchId,
      permissions: new Set(m.role.permissions.map((rp) => rp.permission.code as Permission)),
      accessMode: await this.licenses.accessMode(m.company.accessMode),
    };
  }
}
