import pino from 'pino';

/** JSON logs. Jobs log counts and IDs only, never field values (SEC-LG-1). */
export const logger = pino({
  base: { app: 'eirs-worker' },
  level: process.env.LOG_LEVEL ?? 'info',
});
