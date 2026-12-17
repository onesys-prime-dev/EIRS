import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { json, raw } from 'express';
import type { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import type { PrismaClient } from '@eirs/db';
import { AppModule } from './app.module.js';
import type { AppConfig } from './config.js';
import { contextMiddleware } from './common/context.middleware.js';
import type { Mailer } from './common/mailer.js';

/** Builds the API (used by main.ts and by the tests). */
export async function createApp(deps: {
  config: AppConfig;
  prisma: PrismaClient;
  mailer: Mailer;
}): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule.register(deps), {
    bodyParser: false,
    logger: deps.config.production ? ['error', 'warn'] : ['error', 'warn', 'log'],
  });
  // Only our own Nginx may set X-Forwarded-For (system-design §3.1).
  app.set('trust proxy', deps.config.trustProxy);
  app.disable('x-powered-by');
  app.use(contextMiddleware);
  // SEC-WEB-1: the API returns JSON only, so the strictest policy applies.
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'none'"],
          frameAncestors: ["'none'"],
          baseUri: ["'none'"],
          formAction: ["'none'"],
        },
      },
      crossOriginResourcePolicy: { policy: 'same-origin' },
      hsts: { maxAge: 31_536_000, includeSubDomains: true },
      referrerPolicy: { policy: 'no-referrer' },
    }),
  );
  // SEC-WEB-2: small bodies on the screens' API. A sale of 1,000 lines on the client API needs
  // more; its parser runs first, so the second one finds the body already read.
  app.use('/v1', json({ limit: '1mb', strict: true }));
  app.useBodyParser('json', { limit: '256kb', strict: true });
  // SEC-IN-2: an uploaded sales file is the body itself, up to 10 MB.
  app.use('/api/uploads', raw({ type: 'application/octet-stream', limit: '10mb' }));
  app.enableShutdownHooks();
  return app;
}
