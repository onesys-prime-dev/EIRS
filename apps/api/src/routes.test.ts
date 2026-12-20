/**
 * Every route declares one access rule (SEC-AZ-1, deny by default), and every permission named
 * exists in the matrix. A new handler without @Public/@PartialSession/@SessionOnly/@RequirePermission
 * fails here before it can ship.
 */
import { describe, expect, it } from 'vitest';
import { openApi } from './modules/client-api/openapi.js';
import { PERMISSIONS } from '@eirs/shared';
import { listRoutes } from './testing/routes.js';

describe('routes', () => {
  const all = listRoutes();

  it('finds the routes', () => {
    expect(all.length).toBeGreaterThan(20);
  });

  it('every route has an access rule', () => {
    const missing = all
      .filter((r) => !r.access)
      .map((r) => `${r.method} ${r.path} (${r.controller}.${r.handler})`);
    expect(missing).toEqual([]);
  });

  it('every permission named exists in the matrix', () => {
    const unknown = all
      .filter((r) => r.access?.kind === 'permission' && !(r.access.permission in PERMISSIONS))
      .map((r) => `${r.method} ${r.path}`);
    expect(unknown).toEqual([]);
  });

  it('platform routes use a platform permission, and only those routes do', () => {
    const platform = all.filter((r) => r.access?.kind === 'platform');
    expect(platform.length).toBeGreaterThan(5);
    for (const r of platform) {
      expect(r.path.startsWith('/api/platform/'), r.path).toBe(true);
      expect(
        r.access?.kind === 'platform' && r.access.permission.startsWith('platform.'),
        `${r.method} ${r.path}`,
      ).toBe(true);
    }
    // Nothing under /api/platform may be open to company users or the public.
    const loose = all
      .filter((r) => r.path.startsWith('/api/platform/') && r.access?.kind !== 'platform')
      .filter((r) => !(r.method === 'POST' && r.path === '/api/platform/support/leave'))
      .map((r) => `${r.method} ${r.path}`);
    expect(loose).toEqual([]);
    // Every platform permission in the matrix is used by at least one route.
    const used = new Set<string>(
      platform.map((r) => (r.access?.kind === 'platform' ? r.access.permission : '')),
    );
    const defined = Object.keys(PERMISSIONS).filter((p) => p.startsWith('platform.'));
    expect(defined.filter((p) => !used.has(p))).toEqual([]);
  });

  it('only sign-in, recovery and system routes are public', () => {
    const pub = all
      .filter((r) => r.access?.kind === 'public')
      .map((r) => `${r.method} ${r.path}`)
      .sort();
    expect(pub).toEqual(
      [
        'GET /api/health',
        'GET /api/version',
        'PUT /api/receive_invoice_result',
        'PUT /api/v1/receive_invoice_result',
        'GET /v1/openapi.json',
        'POST /api/auth/invite/accept',
        'POST /api/auth/login',
        'POST /api/auth/password/forgot',
        'POST /api/auth/password/reset',
      ].sort(),
    );
  });

  it('every client API route is described in the OpenAPI file, and no other', () => {
    const described = Object.entries(openApi('0').paths).flatMap(([path, operations]) =>
      Object.keys(operations).map(
        (method) => `${method.toUpperCase()} ${path.replace(/\{(\w+)\}/g, ':$1')}`,
      ),
    );
    const routes = all.filter((r) => r.path.startsWith('/v1/')).map((r) => `${r.method} ${r.path}`);
    expect(described.sort()).toEqual(routes.sort());
  });

  it('every client API route needs an API key, apart from its description', () => {
    for (const r of all.filter((x) => x.path.startsWith('/v1/'))) {
      expect(`${r.path} ${r.access?.kind}`).toBe(
        `${r.path} ${r.path === '/v1/openapi.json' ? 'public' : 'apiKey'}`,
      );
    }
  });

  it('no two handlers share a method and path', () => {
    const keys = all.map((r) => `${r.method} ${r.path}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('changing a user role needs step-up', () => {
    const r = all.find((x) => x.method === 'PATCH' && x.path === '/api/users/:id');
    expect(r?.access).toMatchObject({
      kind: 'permission',
      permission: 'user.manage',
      stepUp: true,
    });
  });
});
