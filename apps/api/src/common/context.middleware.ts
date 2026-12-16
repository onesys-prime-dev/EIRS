import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { requestContext } from './context.js';
import { logger } from './logger.js';

/**
 * Request context (system-design §3.1 step 1): request ID, client IP (Express resolves it from
 * X-Forwarded-For only for the trusted proxy on loopback), user agent. Also sets no-store on every
 * API response and writes one log line per request with no body, query or cookies (SEC-LG-1).
 */
export function contextMiddleware(req: Request, res: Response, next: NextFunction): void {
  const requestId = randomUUID();
  const started = process.hrtime.bigint();
  res.setHeader('X-Request-Id', requestId);
  res.setHeader('Cache-Control', 'no-store');
  res.on('finish', () => {
    const store = requestContext.getStore();
    logger.info(
      {
        requestId,
        method: req.method,
        path: req.path,
        status: res.statusCode,
        ms: Number((process.hrtime.bigint() - started) / 1_000_000n),
        userId: store?.auth?.user.id,
        companyId: store?.apiClient?.companyId ?? store?.auth?.companyId,
        apiKeyId: store?.apiClient?.keyId,
      },
      'request',
    );
  });
  const ua = req.headers['user-agent'];
  requestContext.run(
    { requestId, ip: req.ip ?? null, userAgent: typeof ua === 'string' ? ua.slice(0, 255) : null },
    () => next(),
  );
}
