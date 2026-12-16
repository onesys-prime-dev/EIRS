/**
 * Every route declares one access rule (SEC-AZ-1, deny by default), and every permission named
 * exists in the matrix. A new handler without @Public/@PartialSession/@SessionOnly/@RequirePermission
 * fails here before it can ship.
 */
import 'reflect-metadata';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { describe, expect, it } from 'vitest';
import { PERMISSIONS } from '@eirs/shared';
import { CONTROLLERS } from './app.module.js';
import { ACCESS, type Access } from './common/decorators.js';

const METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'ALL', 'OPTIONS', 'HEAD', 'SEARCH'];

interface Route {
  controller: string;
  handler: string;
  method: string;
  path: string;
  access: Access | undefined;
}

function routes(): Route[] {
  const out: Route[] = [];
  for (const c of CONTROLLERS) {
    const base = String(Reflect.getMetadata(PATH_METADATA, c) ?? '');
    const proto = c.prototype as unknown as Record<string, unknown>;
    for (const name of Object.getOwnPropertyNames(proto)) {
      if (name === 'constructor') continue;
      const fn = proto[name];
      if (typeof fn !== 'function') continue;
      const path = Reflect.getMetadata(PATH_METADATA, fn) as string | undefined;
      if (path === undefined) continue; // a helper, not a route
      const m = Reflect.getMetadata(METHOD_METADATA, fn) as number;
      out.push({
        controller: c.name,
        handler: name,
        method: METHODS[m] ?? String(m),
        path: `/${base}/${path}`.replace(/\/+/g, '/').replace(/\/$/, ''),
        access: (Reflect.getMetadata(ACCESS, fn) ?? Reflect.getMetadata(ACCESS, c)) as
          Access | undefined,
      });
    }
  }
  return out;
}

describe('routes', () => {
  const all = routes();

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

  it('only sign-in, recovery and system routes are public', () => {
    const pub = all
      .filter((r) => r.access?.kind === 'public')
      .map((r) => `${r.method} ${r.path}`)
      .sort();
    expect(pub).toEqual(
      [
        'GET /api/health',
        'GET /api/version',
        'POST /api/auth/invite/accept',
        'POST /api/auth/login',
        'POST /api/auth/password/forgot',
        'POST /api/auth/password/reset',
      ].sort(),
    );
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
