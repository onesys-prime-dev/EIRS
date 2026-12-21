/**
 * Every error code the system returns (system-design §3.6).
 * Responses use { "error": { "code", "message", "field", "requestId" } } and never include internal details.
 */
export const ERRORS = {
  AUTH_INVALID: { status: 401, message: 'Email or password is incorrect.' },
  AUTH_LOCKED: { status: 423, message: 'Too many attempts. Try again later.' },
  AUTH_MFA_REQUIRED: { status: 401, message: 'Two-step verification is required.' },
  AUTH_MFA_INVALID: { status: 401, message: 'The code is not valid.' },
  AUTH_SESSION_EXPIRED: { status: 401, message: 'Your session has ended. Sign in again.' },
  AUTH_STEP_UP_REQUIRED: { status: 403, message: 'Confirm your password and code to continue.' },
  CSRF_INVALID: { status: 403, message: 'The request could not be verified. Reload the page.' },
  PERMISSION_DENIED: { status: 403, message: 'You do not have permission to do this.' },
  NOT_FOUND: { status: 404, message: 'Not found.' },
  CALLBACK_REFUSED: { status: 401, message: 'Not accepted.' },
  VALIDATION_FAILED: { status: 422, message: 'Some fields are not valid.' },
  RATE_LIMITED: { status: 429, message: 'Too many requests. Try again later.' },
  CONFLICT: { status: 409, message: 'This conflicts with an existing record.' },
  PASSWORD_WEAK: {
    status: 422,
    message: 'Choose a longer password that is not a common one (at least 12 characters).',
  },
  TOKEN_INVALID: { status: 400, message: 'This link is not valid or has expired.' },
  LAST_ADMIN: { status: 409, message: 'A company must keep at least one active client admin.' },
  SERIES_IN_USE: {
    status: 409,
    message: 'This number series has been used and cannot be changed.',
  },
  COMPANY_NOT_SELECTED: { status: 409, message: 'Choose a company first.' },
  COMPANY_READ_ONLY: {
    status: 409,
    message: 'This company is read-only. Viewing and exporting still work.',
  },
  SERIES_NOT_SET: {
    status: 409,
    message: 'No active number series for this branch and document type.',
  },
  SERIES_EXHAUSTED: { status: 409, message: 'The approved number series has run out.' },
  TOTALS_MISMATCH: { status: 422, message: 'The totals sent do not match the computed totals.' },
  DUPLICATE_REFERENCE_CONFLICT: {
    status: 409,
    message: 'This POS reference was already used with different content.',
  },
  DOCUMENT_ALREADY_CANCELLED: { status: 409, message: 'This document is already cancelled.' },
  CANCEL_NOT_ALLOWED: {
    status: 409,
    message: 'BIR has already received this document. Issue a credit memo instead.',
  },
  DOCUMENT_CHANGED: {
    status: 409,
    message: 'This record does not match what was issued. Contact support.',
  },
  BIR_NOT_CONFIGURED: { status: 409, message: 'BIR sending is not set up for this company.' },
  API_KEY_INVALID: { status: 401, message: 'The API key is not valid.' },
  ACTION_NOT_ALLOWED: { status: 403, message: 'This API key is not allowed to do that.' },
  UNKNOWN_PRODUCT: { status: 422, message: 'There is no active product with this code.' },
  LICENSE_INVALID: { status: 403, message: 'The license is not valid.' },
  INTERNAL: { status: 500, message: 'Something went wrong. Quote the request ID to support.' },
} as const satisfies Record<string, { status: number; message: string }>;

export type ErrorCode = keyof typeof ERRORS;

export class AppError extends Error {
  readonly status: number;
  constructor(
    readonly code: ErrorCode,
    readonly field?: string,
    message?: string,
    /** Extra facts for the caller: never internal ones. */
    readonly details?: {
      /** Seconds to wait before trying again. */
      retryAfter?: number;
      /** Each total that differed: what was sent and what was computed. */
      totals?: { field: string; sent: string; computed: string }[];
    },
  ) {
    super(message ?? ERRORS[code].message);
    this.name = 'AppError';
    this.status = ERRORS[code].status;
  }
}
