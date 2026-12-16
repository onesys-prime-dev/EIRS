import { pino } from 'pino';

/**
 * Structured logs with redaction (SEC-LG-1). Never log bodies, cookies, tokens, passwords,
 * TINs or claim details. Request lines carry method, route, status, time and request ID only.
 */
export const logger = pino({
  level: process.env.LOG_LEVEL ?? (process.env.NODE_ENV === 'test' ? 'silent' : 'info'),
  base: { app: 'eirs-api' },
  redact: {
    paths: [
      'req.headers.cookie',
      'req.headers.authorization',
      'req.headers["x-csrf-token"]',
      'res.headers["set-cookie"]',
      '*.password',
      '*.newPassword',
      '*.currentPassword',
      '*.token',
      '*.code',
      '*.secret',
      '*.tin',
      '*.idNumber',
    ],
    censor: '[redacted]',
  },
});
