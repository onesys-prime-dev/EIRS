/**
 * Audit trail (SEC-AL-1 to AL-3; data-model §9; system-design §12).
 *
 * - appendAudit() runs inside the caller's transaction, so the record and the change commit or
 *   roll back together. It locks the company's chain head (FOR UPDATE), links the new row to the
 *   previous row's hash and moves the head forward. Lock order everywhere: series, then chain head.
 * - verifyChain() recomputes every hash and reports the first row that does not match.
 * - createAnchor() signs the chain head with Ed25519 once a day; anchors are copied off-server.
 */
import { createHash, sign as edSign, verify as edVerify, type KeyObject } from 'node:crypto';
import { canonicalJson } from '@eirs/crypto';
import { uuidv7 } from '@eirs/shared';

export const PLATFORM_KEY = 'platform';
const ZERO_HASH = Buffer.alloc(32);

/** The raw-query part of a Prisma client or transaction (works for extended clients too). */
export interface RawDb {
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<T>;
  $executeRaw(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<number>;
}

export type AuditActorType = 'user' | 'api_client' | 'system' | 'staff';

export interface AuditEntry {
  /** null = platform chain (Mode B staff actions, system jobs across companies). */
  companyId: string | null;
  actorType: AuditActorType;
  actorId?: string | null;
  actorName: string;
  roleCode?: string | null;
  supportGrantId?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
  module: string;
  action: string;
  entityType?: string | null;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
}

interface HashFields {
  companyKey: string;
  seq: string;
  occurredAt: string;
  actorType: string;
  actorId: string | null;
  actorName: string;
  roleCode: string | null;
  supportGrantId: string | null;
  ip: string | null;
  userAgent: string | null;
  requestId: string | null;
  module: string;
  action: string;
  entityType: string | null;
  entityId: string | null;
  before: unknown;
  after: unknown;
}

/** JSON-safe copy (Dates → ISO strings, undefined dropped, bigint → string). */
export function jsonSafe(v: unknown): unknown {
  if (v === undefined) return null;
  return JSON.parse(
    JSON.stringify(v, (_k, x: unknown) => {
      if (typeof x === 'bigint') return x.toString();
      if (x instanceof Uint8Array) return '[binary]';
      return x;
    }),
  ) as unknown;
}

/** Replaces sensitive fields with "[encrypted]" or "[hidden]" before they reach the audit trail. */
export function auditView(
  obj: Record<string, unknown> | null | undefined,
  encrypted: readonly string[] = [],
  hidden: readonly string[] = ['passwordHash', 'mfaSecret', 'csrfSecret', 'tokenHash', 'codeHash'],
): Record<string, unknown> | null {
  if (!obj) return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (hidden.includes(k)) continue;
    out[k] = encrypted.includes(k) && v != null ? '[encrypted]' : v;
  }
  return out;
}

export function rowHash(prevHash: Uint8Array, f: HashFields): Buffer<ArrayBuffer> {
  return createHash('sha256').update(prevHash).update(canonicalJson(f), 'utf8').digest();
}

function fields(companyKey: string, seq: bigint, occurredAt: Date, e: AuditEntry): HashFields {
  return {
    companyKey,
    seq: seq.toString(),
    occurredAt: occurredAt.toISOString(),
    actorType: e.actorType,
    actorId: e.actorId ?? null,
    actorName: e.actorName,
    roleCode: e.roleCode ?? null,
    supportGrantId: e.supportGrantId ?? null,
    ip: e.ip ?? null,
    userAgent: e.userAgent ? e.userAgent.slice(0, 255) : null,
    requestId: e.requestId ?? null,
    module: e.module,
    action: e.action,
    entityType: e.entityType ?? null,
    entityId: e.entityId ?? null,
    before: jsonSafe(e.before),
    after: jsonSafe(e.after),
  };
}

/** Appends one audit record. Call inside the transaction that makes the change. */
export async function appendAudit(
  tx: RawDb,
  entry: AuditEntry,
): Promise<{ seq: bigint; hash: Buffer }> {
  const companyKey = entry.companyId ?? PLATFORM_KEY;
  const now = new Date();
  type Head = { last_seq: bigint | number; last_hash: Uint8Array };
  let heads = await tx.$queryRaw<Head[]>`
    SELECT last_seq, last_hash FROM audit_chain_heads WHERE company_key = ${companyKey} FOR UPDATE`;
  if (heads.length === 0) {
    // First record of a new chain. Companies get their head at creation (ensureChainHead), so this
    // path is rare; a concurrent first append can deadlock and is retried by withTxRetry.
    await tx.$executeRaw`INSERT IGNORE INTO audit_chain_heads (company_key, last_seq, last_hash, updated_at)
      VALUES (${companyKey}, 0, ${ZERO_HASH}, ${now})`;
    heads = await tx.$queryRaw<Head[]>`
      SELECT last_seq, last_hash FROM audit_chain_heads WHERE company_key = ${companyKey} FOR UPDATE`;
  }
  const head = heads[0];
  if (!head) throw new Error('audit chain head missing');

  const seq = BigInt(head.last_seq) + 1n;
  const prev = Buffer.from(head.last_hash);
  const f = fields(companyKey, seq, now, entry);
  const hash = rowHash(prev, f);
  const before = f.before === null ? null : JSON.stringify(f.before);
  const after = f.after === null ? null : JSON.stringify(f.after);

  await tx.$executeRaw`INSERT INTO audit_logs (company_id, company_key, seq, occurred_at, actor_type,
      actor_id, actor_name, role_code, support_grant_id, ip, user_agent, request_id, module, action,
      entity_type, entity_id, before_json, after_json, prev_hash, row_hash)
    VALUES (${entry.companyId}, ${companyKey}, ${seq}, ${now}, ${f.actorType}, ${f.actorId},
      ${f.actorName}, ${f.roleCode}, ${f.supportGrantId}, ${f.ip}, ${f.userAgent}, ${f.requestId},
      ${f.module}, ${f.action}, ${f.entityType}, ${f.entityId},
      CAST(${before} AS JSON), CAST(${after} AS JSON), ${prev}, ${hash})`;
  await tx.$executeRaw`UPDATE audit_chain_heads SET last_seq = ${seq}, last_hash = ${hash},
    updated_at = ${now} WHERE company_key = ${companyKey}`;
  return { seq, hash };
}

interface StoredRow {
  seq: bigint | number;
  occurred_at: Date;
  actor_type: string;
  actor_id: string | null;
  actor_name: string;
  role_code: string | null;
  support_grant_id: string | null;
  ip: string | null;
  user_agent: string | null;
  request_id: string | null;
  module: string;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  before_json: unknown;
  after_json: unknown;
  prev_hash: Uint8Array;
  row_hash: Uint8Array;
}

export interface VerifyResult {
  ok: boolean;
  checked: number;
  lastSeq: string;
  /** First sequence number whose hash or link does not match. */
  brokenAt?: string;
  reason?: string;
}

function parseJsonCol(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  return typeof v === 'string' ? (JSON.parse(v) as unknown) : v;
}

/** Recomputes the whole chain for one company (or the platform) and checks the head. */
export async function verifyChain(db: RawDb, companyId: string | null): Promise<VerifyResult> {
  const companyKey = companyId ?? PLATFORM_KEY;
  let prev: Buffer = ZERO_HASH;
  let expectSeq = 1n;
  let checked = 0;
  for (;;) {
    const rows = await db.$queryRaw<StoredRow[]>`
      SELECT seq, occurred_at, actor_type, actor_id, actor_name, role_code, support_grant_id, ip,
        user_agent, request_id, module, action, entity_type, entity_id, before_json, after_json,
        prev_hash, row_hash
      FROM audit_logs WHERE company_key = ${companyKey} AND seq >= ${expectSeq}
      ORDER BY seq LIMIT 1000`;
    if (rows.length === 0) break;
    for (const r of rows) {
      const seq = BigInt(r.seq);
      if (seq !== expectSeq) {
        return {
          ok: false,
          checked,
          lastSeq: (expectSeq - 1n).toString(),
          brokenAt: expectSeq.toString(),
          reason: 'missing row',
        };
      }
      if (!Buffer.from(r.prev_hash).equals(prev)) {
        return {
          ok: false,
          checked,
          lastSeq: seq.toString(),
          brokenAt: seq.toString(),
          reason: 'link to previous row broken',
        };
      }
      const f: HashFields = {
        companyKey,
        seq: seq.toString(),
        occurredAt: new Date(r.occurred_at).toISOString(),
        actorType: r.actor_type,
        actorId: r.actor_id,
        actorName: r.actor_name,
        roleCode: r.role_code,
        supportGrantId: r.support_grant_id,
        ip: r.ip,
        userAgent: r.user_agent,
        requestId: r.request_id,
        module: r.module,
        action: r.action,
        entityType: r.entity_type,
        entityId: r.entity_id,
        before: parseJsonCol(r.before_json),
        after: parseJsonCol(r.after_json),
      };
      const h = rowHash(prev, f);
      if (!h.equals(Buffer.from(r.row_hash))) {
        return {
          ok: false,
          checked,
          lastSeq: seq.toString(),
          brokenAt: seq.toString(),
          reason: 'row content changed',
        };
      }
      prev = h;
      expectSeq = seq + 1n;
      checked++;
    }
  }
  const heads = await db.$queryRaw<{ last_seq: bigint | number; last_hash: Uint8Array }[]>`
    SELECT last_seq, last_hash FROM audit_chain_heads WHERE company_key = ${companyKey}`;
  const head = heads[0];
  const lastSeq = (expectSeq - 1n).toString();
  if (
    head &&
    (BigInt(head.last_seq) !== expectSeq - 1n || !Buffer.from(head.last_hash).equals(prev))
  ) {
    return {
      ok: false,
      checked,
      lastSeq,
      brokenAt: lastSeq,
      reason: 'chain head does not match the last row',
    };
  }
  return { ok: true, checked, lastSeq };
}

// ───────── Anchors (SEC-AL-3) ─────────

export interface AnchorRecord {
  id: string;
  companyKey: string;
  seq: string;
  rowHash: string;
  anchoredAt: string;
  keyId: string;
  signature: string;
}

function anchorMessage(a: Omit<AnchorRecord, 'id' | 'signature'>): Buffer<ArrayBuffer> {
  return Buffer.from(canonicalJson(a), 'utf8');
}

/** Signs the current chain head and stores the anchor. Returns it for the off-server copy. */
export async function createAnchor(
  db: RawDb,
  companyKey: string,
  key: { id: string; privateKey: KeyObject },
  externalLocation: string | null,
): Promise<AnchorRecord | null> {
  const heads = await db.$queryRaw<{ last_seq: bigint | number; last_hash: Uint8Array }[]>`
    SELECT last_seq, last_hash FROM audit_chain_heads WHERE company_key = ${companyKey}`;
  const head = heads[0];
  if (!head || BigInt(head.last_seq) === 0n) return null;
  const body = {
    companyKey,
    seq: BigInt(head.last_seq).toString(),
    rowHash: Buffer.from(head.last_hash).toString('hex'),
    anchoredAt: new Date().toISOString(),
    keyId: key.id,
  };
  const signature = edSign(null, anchorMessage(body), key.privateKey);
  const id = uuidv7();
  await db.$executeRaw`INSERT INTO audit_anchors (id, company_key, seq, row_hash, signature, key_id,
      anchored_at, external_location)
    VALUES (${id}, ${companyKey}, ${BigInt(body.seq)}, ${Buffer.from(head.last_hash)}, ${signature},
      ${key.id}, ${new Date(body.anchoredAt)}, ${externalLocation})`;
  return { id, ...body, signature: signature.toString('base64') };
}

export function verifyAnchor(a: AnchorRecord, publicKey: KeyObject): boolean {
  const { id: _id, signature, ...body } = a;
  return edVerify(null, anchorMessage(body), publicKey, Buffer.from(signature, 'base64'));
}

/** Creates the chain head for a company (or the platform) before anyone appends to it. */
export async function ensureChainHead(db: RawDb, companyId: string | null): Promise<void> {
  const companyKey = companyId ?? PLATFORM_KEY;
  await db.$executeRaw`INSERT IGNORE INTO audit_chain_heads (company_key, last_seq, last_hash, updated_at)
    VALUES (${companyKey}, 0, ${ZERO_HASH}, ${new Date()})`;
}
