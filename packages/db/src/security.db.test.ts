/**
 * Database locks (SEC-DB-2, SEC-DB-3; data-model §11–12). Every forbidden statement is run as the
 * app user (grants must stop it) and, for triggers, as the schema owner (triggers must stop it).
 * Runs against DB_TEST_NAME. Test rows use fresh IDs: insert-only rows cannot be cleaned up.
 */
import { randomBytes, randomInt } from 'node:crypto';
import mariadb, { type Connection } from 'mariadb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidv7 } from '@eirs/shared';
import { dbTarget, driverOptions, loadEnv } from './env.js';

loadEnv();
const testDb = process.env.DB_TEST_NAME!;
let app: Connection;
let owner: Connection;

const companyId = uuidv7();
const branchId = uuidv7();
const seriesId = uuidv7();
const tin = String(randomInt(100_000_000, 999_999_999));

async function connect(role: 'app' | 'migrator'): Promise<Connection> {
  const t = dbTarget(role, testDb);
  return mariadb.createConnection(driverOptions(t));
}

/** Expects the statement to fail with one of the MySQL error numbers given. */
async function refused(conn: Connection, sql: string, params: unknown[], errnos: number[]) {
  let err: { errno?: number; sqlState?: string } | undefined;
  try {
    await conn.query(sql, params);
  } catch (e) {
    err = e as { errno?: number; sqlState?: string };
  }
  expect(err, `should be refused: ${sql}`).toBeDefined();
  expect(errnos).toContain(err!.errno);
}

const DENIED = [1142, 1143, 1044]; // table, column, database access denied
const TRIGGER = [1644]; // SIGNAL SQLSTATE '45000'
const DUPLICATE = [1062];

beforeAll(async () => {
  app = await connect('app');
  owner = await connect('migrator');
  await owner.query(
    `INSERT INTO companies (id, registered_name, tin, head_office_branch_code, rdo_code, address_line,
       city, province, zip, vat_registered) VALUES (?, 'Test Co', ?, '00000', '050', 'Line', 'City', 'Prov', '1000', 1)`,
    [companyId, tin],
  );
  await owner.query(
    `INSERT INTO branches (id, company_id, branch_code, name, address_line, city, province, zip, is_head_office)
     VALUES (?, ?, '00000', 'Head office', 'Line', 'City', 'Prov', '1000', 1)`,
    [branchId, companyId],
  );
  await owner.query(
    `INSERT INTO document_series (id, company_id, branch_id, doc_type, prefix, padding, start_number, next_number)
     VALUES (?, ?, ?, 'INVOICE', 'INV', 10, 1, 1)`,
    [seriesId, companyId, branchId],
  );
  await app.query(
    `INSERT INTO audit_logs (company_id, company_key, seq, occurred_at, actor_type, actor_name, module, action,
       prev_hash, row_hash) VALUES (?, ?, 1, UTC_TIMESTAMP(3), 'system', 'test', 'test', 'test.insert', ?, ?)`,
    [companyId, companyId, randomBytes(32), randomBytes(32)],
  );
});

afterAll(async () => {
  await app?.end();
  await owner?.end();
});

describe('app user rights (grants)', () => {
  it('cannot change or delete audit records', async () => {
    await refused(
      app,
      'UPDATE audit_logs SET action = ? WHERE company_id = ?',
      ['x', companyId],
      DENIED,
    );
    await refused(app, 'DELETE FROM audit_logs WHERE company_id = ?', [companyId], DENIED);
    await refused(app, 'DELETE FROM audit_anchors WHERE 1 = 0', [], DENIED);
  });

  it('cannot write roles, permissions or settings', async () => {
    await refused(
      app,
      `INSERT INTO roles (id, code, name, scope) VALUES (?, 'x', 'x', 'company')`,
      [uuidv7()],
      DENIED,
    );
    await refused(app, 'DELETE FROM role_permissions WHERE 1 = 0', [], DENIED);
    await refused(
      app,
      `INSERT INTO system_settings (\`key\`, value) VALUES ('software.version', 'x')`,
      [],
      DENIED,
    );
  });

  it('can only change the counter and status of a number series', async () => {
    await refused(
      app,
      'UPDATE document_series SET prefix = ? WHERE id = ?',
      ['X', seriesId],
      DENIED,
    );
    await refused(
      app,
      'UPDATE document_series SET start_number = 5 WHERE id = ?',
      [seriesId],
      DENIED,
    );
    await refused(app, 'DELETE FROM document_series WHERE id = ?', [seriesId], DENIED);
    await app.query(
      'UPDATE document_series SET next_number = next_number + 1, first_used_at = UTC_TIMESTAMP(3) WHERE id = ?',
      [seriesId],
    );
  });

  it('cannot delete companies or change the schema', async () => {
    await refused(app, 'DELETE FROM companies WHERE id = ?', [companyId], DENIED);
    await refused(app, 'DROP TABLE audit_logs', [], DENIED);
    await refused(app, 'ALTER TABLE invoices_x ADD c INT', [], [...DENIED, 1146]);
    await refused(app, 'DROP TRIGGER trg_audit_logs_no_update', [], DENIED);
  });

  it('cannot move the series counter down (trigger)', async () => {
    await refused(
      app,
      'UPDATE document_series SET next_number = 1 WHERE id = ?',
      [seriesId],
      TRIGGER,
    );
  });
});

describe('triggers stop even the schema owner', () => {
  it('audit records are insert-only', async () => {
    await refused(
      owner,
      'UPDATE audit_logs SET action = ? WHERE company_id = ?',
      ['x', companyId],
      TRIGGER,
    );
    await refused(owner, 'DELETE FROM audit_logs WHERE company_id = ?', [companyId], TRIGGER);
  });

  it('series format is fixed after first use, and closed series stay closed', async () => {
    await refused(
      owner,
      'UPDATE document_series SET prefix = ? WHERE id = ?',
      ['X', seriesId],
      TRIGGER,
    );
    await refused(
      owner,
      'UPDATE document_series SET padding = 8 WHERE id = ?',
      [seriesId],
      TRIGGER,
    );
    await refused(
      owner,
      'UPDATE document_series SET next_number = 1 WHERE id = ?',
      [seriesId],
      TRIGGER,
    );
    await refused(owner, 'DELETE FROM document_series WHERE id = ?', [seriesId], TRIGGER);
    await owner.query(`UPDATE document_series SET status = 'closed' WHERE id = ?`, [seriesId]);
    await refused(
      owner,
      `UPDATE document_series SET status = 'active' WHERE id = ?`,
      [seriesId],
      TRIGGER,
    );
  });

  it('audit chain heads only move forward', async () => {
    const key = uuidv7();
    await owner.query(
      'INSERT INTO audit_chain_heads (company_key, last_seq, last_hash, updated_at) VALUES (?, 5, ?, UTC_TIMESTAMP(3))',
      [key, randomBytes(32)],
    );
    await refused(
      owner,
      'UPDATE audit_chain_heads SET last_seq = 4 WHERE company_key = ?',
      [key],
      TRIGGER,
    );
    await refused(owner, 'DELETE FROM audit_chain_heads WHERE company_key = ?', [key], TRIGGER);
  });
});

describe('unique rules', () => {
  it('allows one active series per branch and type', async () => {
    const s1 = uuidv7();
    await owner.query(
      `INSERT INTO document_series (id, company_id, branch_id, doc_type, prefix, padding, start_number, next_number)
       VALUES (?, ?, ?, 'CREDIT_MEMO', 'CM', 10, 1, 1)`,
      [s1, companyId, branchId],
    );
    await refused(
      owner,
      `INSERT INTO document_series (id, company_id, branch_id, doc_type, prefix, padding, start_number, next_number)
       VALUES (?, ?, ?, 'CREDIT_MEMO', 'CM2', 10, 1, 1)`,
      [uuidv7(), companyId, branchId],
      DUPLICATE,
    );
  });

  it('allows one production company per TIN and branch code, but any number of sandboxes', async () => {
    const insert = (id: string, sandboxOf: string | null) =>
      owner.query(
        `INSERT INTO companies (id, registered_name, tin, head_office_branch_code, rdo_code, address_line,
           city, province, zip, vat_registered, sandbox_of) VALUES (?, 'Dup', ?, '00000', '050', 'L', 'C', 'P', '1000', 1, ?)`,
        [id, tin, sandboxOf],
      );
    await refused(
      owner,
      `INSERT INTO companies (id, registered_name, tin, head_office_branch_code, rdo_code, address_line,
         city, province, zip, vat_registered) VALUES (?, 'Dup', ?, '00000', '050', 'L', 'C', 'P', '1000', 1)`,
      [uuidv7(), tin],
      DUPLICATE,
    );
    await insert(uuidv7(), companyId);
    await insert(uuidv7(), companyId);
  });

  it('stops a membership pointing at another company’s branch', async () => {
    const otherCo = uuidv7();
    await owner.query(
      `INSERT INTO companies (id, registered_name, tin, head_office_branch_code, rdo_code, address_line,
         city, province, zip, vat_registered) VALUES (?, 'Other', ?, '00000', '050', 'L', 'C', 'P', '1000', 1)`,
      [otherCo, String(randomInt(100_000_000, 999_999_999))],
    );
    const userId = uuidv7();
    await owner.query(`INSERT INTO users (id, email, name) VALUES (?, ?, 'T')`, [
      userId,
      `${userId}@example.test`,
    ]);
    const [role] = await owner.query<{ id: string }[]>(
      `SELECT id FROM roles WHERE code = 'encoder'`,
    );
    await refused(
      owner,
      `INSERT INTO user_memberships (id, company_id, user_id, role_id, branch_id) VALUES (?, ?, ?, ?, ?)`,
      [uuidv7(), otherCo, userId, role!.id, branchId],
      [1452],
    );
  });
});
