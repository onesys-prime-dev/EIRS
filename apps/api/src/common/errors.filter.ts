import { Catch, HttpException, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';
import { ZodError } from 'zod';
import { AppError, ERRORS, type ErrorCode } from '@eirs/shared';
import { TenantViolation } from '@eirs/db';
import { requestContext } from './context.js';
import { logger } from './logger.js';

/**
 * One error shape for every response (system-design §3.1 step 9, SEC-WEB-3):
 * { "error": { "code", "message", "field", "requestId" } }. No stack traces or SQL.
 */
@Catch()
export class ErrorsFilter implements ExceptionFilter {
  catch(e: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const requestId = requestContext.getStore()?.requestId ?? null;
    let code: ErrorCode = 'INTERNAL';
    let field: string | undefined;
    let message: string | undefined;
    let details: AppError['details'];
    // Nest turns the body parser's "too large" into an HttpException; either way it stays a 413.
    const tooLarge =
      (e instanceof HttpException && e.getStatus() === 413) ||
      (isBodyParserError(e) && e.type === 'entity.too.large');

    if (e instanceof AppError) {
      code = e.code;
      field = e.field;
      message = e.message;
      details = e.details;
    } else if (e instanceof ZodError) {
      code = 'VALIDATION_FAILED';
      const issue = e.issues[0];
      field = issue?.path.join('.') || undefined;
      message = issue ? `${ERRORS.VALIDATION_FAILED.message} ${issue.message}` : undefined;
    } else if (e instanceof TenantViolation) {
      // Someone asked for another company's data: refuse and record it as a security event.
      code = 'NOT_FOUND';
      logger.warn({ event: 'tenant_violation', requestId, detail: e.message }, 'security');
    } else if (isPrismaKnown(e) && e.code === 'P2025') {
      code = 'NOT_FOUND';
    } else if (isPrismaKnown(e) && e.code === 'P2002') {
      code = 'CONFLICT';
    } else if (tooLarge) {
      code = 'VALIDATION_FAILED';
      message = 'The request is too large.';
    } else if (e instanceof HttpException) {
      const status = e.getStatus();
      code =
        status === 404
          ? 'NOT_FOUND'
          : status === 400
            ? 'VALIDATION_FAILED'
            : status === 429
              ? 'RATE_LIMITED'
              : 'INTERNAL';
      if (code === 'INTERNAL')
        logger.error({ requestId, status, err: e.message }, 'http exception');
    } else if (isBodyParserError(e)) {
      code = 'VALIDATION_FAILED';
      message = 'The request body is not valid JSON.';
    } else {
      logger.error(
        { requestId, err: e instanceof Error ? { message: e.message, stack: e.stack } : String(e) },
        'unhandled error',
      );
    }

    const status = tooLarge ? 413 : ERRORS[code].status;
    if (details?.retryAfter) res.setHeader('Retry-After', String(details.retryAfter));
    res.status(status).json({
      error: {
        code,
        message: message ?? ERRORS[code].message,
        field: field ?? null,
        requestId,
        ...(details?.totals ? { totals: details.totals } : {}),
      },
    });
  }
}

function isPrismaKnown(e: unknown): e is { code: string } {
  return (
    typeof e === 'object' &&
    e !== null &&
    'code' in e &&
    (e as { name?: string }).name === 'PrismaClientKnownRequestError'
  );
}

function isBodyParserError(e: unknown): e is { type: string } {
  return (
    typeof e === 'object' &&
    e !== null &&
    typeof (e as { type?: unknown }).type === 'string' &&
    String((e as { type: string }).type).startsWith('entity.')
  );
}
