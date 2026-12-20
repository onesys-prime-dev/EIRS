/**
 * Every route, every type of user. For each route that needs a permission, each role must be let in
 * exactly when the permission matrix (packages/shared) says so, and no request may crash the server
 * (a 500), even with an empty body. Also: nothing is open without signing in, and one company's
 * records cannot be reached from another company. All data is made up.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ROLES } from '@eirs/shared';
import {
  base,
  makeCompany,
  makeUser,
  signIn,
  startApp,
  stopApp,
  type Client,
  type TestCompany,
} from './testing/harness.js';
import { SESSION_COOKIE } from './common/cookies.js';
import { listRoutes } from './testing/routes.js';

const COMPANY_ROLES = [
  'client_admin',
  'encoder',
  'accountant',
  'auditor',
  'esp_admin',
  'esp_support',
];
const WRITE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

let A: TestCompany;
let B: TestCompany;
const clients = new Map<string, Client>();
let outsider: Client;

const fill = (path: string) => path.replace(/:[A-Za-z]+/g, () => randomUUID());

/** A raw call: files and PDFs come back as non-JSON, which the test client cannot parse. */
async function call(c: Client | null, method: string, path: string) {
  const headers: Record<string, string> = {};
  if (c?.cookie) headers.cookie = `${SESSION_COOKIE}=${c.cookie}`;
  if (c?.csrf) headers['x-csrf-token'] = c.csrf;
  const body = WRITE.has(method) ? '{}' : undefined;
  if (body) headers['content-type'] = 'application/json';
  const res = await fetch(base + path, { method, headers, body });
  const text = await res.text();
  let code: string | undefined;
  try {
    code = (JSON.parse(text) as { error?: { code?: string } }).error?.code;
  } catch {
    code = undefined;
  }
  return { status: res.status, code };
}

beforeAll(async () => {
  await startApp();
  A = await makeCompany('matrix-A');
  B = await makeCompany('matrix-B');
  for (const role of COMPANY_ROLES) {
    const u = await makeUser(`matrix-${role}`, [{ companyId: A.id, role }]);
    clients.set(role, await signIn(u, A.id));
  }
  outsider = await signIn(
    await makeUser('matrix-outsider', [{ companyId: B.id, role: 'client_admin' }]),
    B.id,
  );
}, 120_000);
afterAll(stopApp);

describe('the permission matrix, route by route', () => {
  const routes = listRoutes().filter((r) => r.access?.kind === 'permission');

  it('covers every route that needs a permission', () => {
    expect(routes.length).toBeGreaterThan(90);
  });

  for (const role of COMPANY_ROLES) {
    it(`${role}: allowed exactly where the matrix says, and nothing crashes`, async () => {
      const def = ROLES.find((r) => r.code === role)!;
      const wrong: string[] = [];
      for (const r of routes) {
        const needs = (r.access as { permission: string }).permission;
        const res = await call(clients.get(role)!, r.method, fill(r.path));
        const denied = res.code === 'PERMISSION_DENIED';
        const shouldDeny = !(def.permissions as readonly string[]).includes(needs);
        if (res.status >= 500) wrong.push(`${r.method} ${r.path} -> ${res.status} (crash)`);
        else if (shouldDeny && !(res.status === 403 && denied)) {
          wrong.push(
            `${r.method} ${r.path} needs ${needs}: should be refused, got ${res.status} ${res.code ?? ''}`,
          );
        } else if (!shouldDeny && denied) {
          wrong.push(`${r.method} ${r.path} needs ${needs}: should be allowed, was refused`);
        }
      }
      expect(wrong).toEqual([]);
    }, 180_000);
  }
});

describe('nothing is open without signing in', () => {
  it('every route except the public ones answers 401 with no session or key', async () => {
    const open: string[] = [];
    for (const r of listRoutes().filter((x) => x.access?.kind !== 'public')) {
      const res = await call(null, r.method, fill(r.path));
      if (res.status !== 401) open.push(`${r.method} ${r.path} -> ${res.status} ${res.code ?? ''}`);
    }
    expect(open).toEqual([]);
  }, 120_000);

  it('a wrong API key is refused on every client API route', async () => {
    for (const r of listRoutes().filter((x) => x.access?.kind === 'apiKey')) {
      const res = await fetch(base + fill(r.path), {
        method: r.method,
        headers: {
          authorization: 'Bearer eirs_not_a_real_key',
          'content-type': 'application/json',
        },
        body: WRITE.has(r.method) ? '{}' : undefined,
      });
      expect(res.status, `${r.method} ${r.path}`).toBe(401);
    }
  });
});

describe('another company cannot be reached', () => {
  it('a user of company B sees nothing of company A by ID, on any read route', async () => {
    const reads = listRoutes().filter(
      (r) => r.method === 'GET' && r.access?.kind === 'permission' && r.path.includes(':'),
    );
    const leaks: string[] = [];
    for (const r of reads) {
      const res = await call(outsider, r.method, fill(r.path));
      // Random IDs: the answer must be "not found", never data and never a crash.
      if (res.status >= 500 || res.status === 200) leaks.push(`${r.path} -> ${res.status}`);
    }
    expect(leaks).toEqual([]);
  });

  it('the active company is not a free choice: choosing a company the user is not in is refused', async () => {
    const res = await call(outsider, 'POST', '/api/me/company');
    expect(res.status).toBeLessThan(500);
    const r = await outsider.req('POST', '/api/me/company', { companyId: A.id });
    expect([403, 404, 422]).toContain(r.status);
    expect((await outsider.req('GET', '/api/me')).body.activeCompanyId).toBe(B.id);
  });
});
