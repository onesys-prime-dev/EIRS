import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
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
  // Only Nginx on this machine may set X-Forwarded-For (system-design §3.1).
  app.set('trust proxy', 'loopback');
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
  // SEC-WEB-2: small bodies on the screens' API. The client API (/v1) sets its own limit (Step 7).
  app.useBodyParser('json', { limit: '256kb', strict: true });
  app.enableShutdownHooks();
  return app;
}
