import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import { PrismaClient } from './generated/client.js';
import { dbTarget, driverOptions, type DbRole } from './env.js';

export interface CreateClientOptions {
  /** Database user: the running app is always 'app'; migrations and seeds use 'migrator'. */
  role?: Exclude<DbRole, 'admin'>;
  /** Schema name; defaults to DB_NAME. */
  database?: string;
  connectionLimit?: number;
}

/**
 * The only place Prisma clients are created (system-design §2). Apps get this client wrapped
 * with the company filter; the bare client is for platform code and is reviewed (CODEOWNERS).
 */
export function createPrismaClient(opts: CreateClientOptions = {}): PrismaClient {
  const t = dbTarget(opts.role ?? 'app', opts.database);
  // Times are stored in UTC (system-design §3.4): driverOptions sets timezone Z.
  const adapter = new PrismaMariaDb({
    ...driverOptions(t),
    connectionLimit: opts.connectionLimit ?? 10,
  });
  return new PrismaClient({
    adapter,
    // Explicit: Prisma's default interactive transaction timeout (5 s) is too short under load
    // for the issue transaction, and too long to hold the series lock. Tuned in the load test.
    transactionOptions: { maxWait: 5_000, timeout: 10_000 },
  });
}

export type { PrismaClient };
