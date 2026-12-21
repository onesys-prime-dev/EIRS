/**
 * What to do about each BIR code (system-design §8.2). Request errors come back as HTTP errors
 * with an `E..` code; per-document results carry the `SUC`, `SYN` and `ERR` codes.
 */
export type Action =
  /** Try again later; nothing is wrong with the document. */
  | 'retry'
  /** A key, credential, address or setting is wrong: the client administrator must fix it, then retry. */
  | 'fix_and_retry'
  /** The document or our software is wrong: needs our attention. */
  | 'permanent'
  /** BIR already has this unique ID: treat as received and confirm by inquiry. */
  | 'duplicate'
  | 'success';

/** Request errors (API Guide v2.3 §7.1.3). */
export function classifyRequestError(code: string): Action {
  switch (code) {
    case 'E19': // too frequent (sandbox throttle)
    case 'E99': // BIR's own error
    case 'E03': // token expired or unknown: log in again
      return 'retry';
    case 'E14': // submitId used before: BIR has it
      return 'duplicate';
    case 'E01':
    case 'E02':
    case 'E04':
    case 'E06':
    case 'E07':
    case 'E08':
    case 'E12':
    case 'E13':
    case 'E23':
    case 'E24':
      return 'fix_and_retry';
    case 'E05': // our clock is outside BIR's window: handled by the clock check, then retry
      return 'retry';
    default:
      // E11, E15, E16, E17, E18, E21, E22, E31 and anything new: our request is wrong.
      return 'permanent';
  }
}

/** Per-document result codes (API Guide v2.3 §7.3.3.7.3). */
export function classifyResultCode(code: string): Action {
  switch (code) {
    case 'SUC001':
      return 'success';
    case 'SYN003':
      return 'duplicate';
    case 'ERR001': // seller TIN not known to BIR
    case 'ERR006': // EIS cert number in the ID is not the sender's
    case 'SYN002': // signature does not verify: wrong or replaced signing key
      return 'fix_and_retry';
    default:
      // SYN004 schema, ERR002..ERR005, ERR007, ERR011..ERR015, ERR999: the document is wrong.
      return 'permanent';
  }
}

export class BirError extends Error {
  /** Set when nothing reached BIR: the sign-in failed, or no connection was ever made. */
  notSent = false;

  constructor(
    message: string,
    readonly kind: 'request' | 'network' | 'timeout' | 'protocol' | 'config',
    readonly code?: string,
    readonly httpStatus?: number,
  ) {
    super(message);
    this.name = 'BirError';
  }

  get action(): Action {
    if (this.kind === 'network' || this.kind === 'timeout') return 'retry';
    if (this.kind === 'request' && this.code) return classifyRequestError(this.code);
    if (this.kind === 'config') return 'fix_and_retry';
    return 'permanent';
  }

  /** True when a submit may have reached BIR even though we got no answer. */
  get replyLost(): boolean {
    return !this.notSent && (this.kind === 'network' || this.kind === 'timeout');
  }
}
