import { Inject, Injectable } from '@nestjs/common';
import { tenantClient, type PrismaClient, type TenantClient } from '@eirs/db';
import { PRISMA } from '../config.js';
import { companyId } from './context.js';

/** The database as the signed-in user's company sees it (SEC-AZ-3). */
@Injectable()
export class TenantDb {
  constructor(@Inject(PRISMA) private readonly base: PrismaClient) {}

  get(): TenantClient {
    return tenantClient(this.base, companyId());
  }
}
