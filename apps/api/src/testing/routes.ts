/** Lists the API's routes with their access rules, read from the Nest decorators (tests only). */
import 'reflect-metadata';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { CONTROLLERS } from '../app.module.js';
import { ACCESS, type Access } from '../common/decorators.js';

const METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'ALL', 'OPTIONS', 'HEAD', 'SEARCH'];

export interface Route {
  controller: string;
  handler: string;
  method: string;
  path: string;
  access: Access | undefined;
}

export function listRoutes(): Route[] {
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
