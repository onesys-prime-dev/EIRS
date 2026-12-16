/**
 * POST /v1/check { licenseKey, version, installationId } → { license } or 403. Runs behind a TLS
 * proxy on our side. It accepts nothing else and stores only when each licence was last seen.
 */
import type { KeyObject } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { signRecord, type LicenseBook } from './licenses.js';

const MAX_BODY = 1000;
const PER_MINUTE = 30;
const FIELD = /^[A-Za-z0-9._-]{1,64}$/;

function answer(res: ServerResponse, status: number, body: object): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<string | null> {
  let text = '';
  for await (const chunk of req) {
    text += String(chunk);
    if (text.length > MAX_BODY) return null;
  }
  return text;
}

export function createLicenseServer(book: LicenseBook, key: KeyObject): Server {
  const calls = new Map<string, { from: number; count: number }>();
  /** A fixed window per address is enough: a real client calls once a day. */
  const tooMany = (address: string): boolean => {
    const now = Date.now();
    if (calls.size > 10_000) calls.clear();
    const seen = calls.get(address);
    if (!seen || now - seen.from > 60_000) {
      calls.set(address, { from: now, count: 1 });
      return false;
    }
    return ++seen.count > PER_MINUTE;
  };

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== 'POST' || req.url !== '/v1/check') return answer(res, 404, {});
    if (tooMany(req.socket.remoteAddress ?? '')) return answer(res, 429, {});
    const text = await readBody(req);
    let body: { licenseKey?: unknown; version?: unknown; installationId?: unknown };
    try {
      body = JSON.parse(text ?? '') as typeof body;
    } catch {
      return answer(res, 400, {});
    }
    const { licenseKey, version, installationId } = body ?? {};
    const field = (v: unknown): v is string => typeof v === 'string' && FIELD.test(v);
    if (!field(licenseKey) || !field(version) || !field(installationId)) {
      return answer(res, 400, {});
    }
    const record = await book.change((all) => {
      const r = all.find((x) => x.licenseId === licenseKey);
      if (!r || r.cancelled || new Date(r.paidUntil) < new Date()) return null;
      // A licence copied to a second server is refused; we release it by hand when it moves.
      if (r.installationId && r.installationId !== installationId) return null;
      r.installationId = installationId;
      r.lastSeenAt = new Date().toISOString();
      r.lastVersion = version;
      return { ...r };
    });
    // One answer for unknown, cancelled, unpaid and copied: nothing to probe.
    return record
      ? answer(res, 200, { license: signRecord(key, record) })
      : answer(res, 403, { status: 'refused' });
  };

  const server = createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      console.error(e instanceof Error ? e.message : e);
      if (!res.headersSent) answer(res, 500, {});
    });
  });
  server.requestTimeout = 10_000;
  server.headersTimeout = 10_000;
  return server;
}
