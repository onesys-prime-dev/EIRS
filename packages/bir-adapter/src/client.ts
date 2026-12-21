/**
 * The HTTP side of BIR's EIS API: login with a session key, submit signed encrypted batches, ask
 * for results. TLS verification is always on (SEC-CR-1); plain http is allowed only to loopback,
 * for the fake BIR server. Only the configured BIR address can be called (S6.7).
 */
import { constants, createPublicKey, publicEncrypt, type KeyObject } from 'node:crypto';
import { BirError } from './errors.js';
import { signDocument } from './jws.js';
import {
  MAX_DOCS_PER_SUBMIT,
  TOKEN_RENEW_MARGIN_MS,
  aesDecrypt,
  aesEncrypt,
  hmacHeader,
  newSubmitId,
  parsePhDatetime,
  phDatetime,
  randomAuthKey,
} from './protocol.js';

export interface BirClientConfig {
  /** Origin of BIR's EIS API (and any path before `/api`), e.g. https://eis.example.gov.ph */
  baseUrl: string;
  /** The EIS Cert Number: `accreditationId` header and the start of every submit ID. */
  accreditationId: string;
  applicationId: string;
  /** Application key from BIR's portal: signs the login call. */
  appKey: string;
  userId: string;
  password: string;
  /** BIR's public key (PEM), for the login data. */
  birPublicKeyPem: string;
  /** The EIS key ID of our signing key pair, and the private key (PEM) of it. */
  eisKeyId: string;
  signingKey: KeyObject;
  timeoutMs?: number;
}

export interface BirSession {
  authToken: string;
  sessionKey: string;
  expiresAt: Date;
}

export interface SubmitReceipt {
  submitId: string;
  ackId: string;
  message: string;
}

export interface DocResult {
  eisUniqueId: string;
  code: string;
  description: string;
}

export type InquiryResult =
  /** BIR has the batch and has not finished it ("within the next business day"). */
  | { state: 'processing'; submitId: string }
  /** BIR has no such submission: the batch never arrived. */
  | { state: 'unknown'; submitId: string; reason: string }
  | { state: 'completed'; submitId: string; documents: DocResult[] };

type Fetch = typeof fetch;

const LOOPBACK = new Set(['127.0.0.1', '::1', '[::1]', 'localhost']);

/** The only address this client may call, checked once at construction and for every request. */
export function checkBaseUrl(baseUrl: string): URL {
  let u: URL;
  try {
    u = new URL(baseUrl);
  } catch {
    throw new BirError('BIR address is not a valid URL', 'config');
  }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && LOOPBACK.has(u.hostname))) {
    throw new BirError(
      'BIR address must be https (http only to this machine, for the fake server)',
      'config',
    );
  }
  if (u.username || u.password)
    throw new BirError('BIR address must not hold a password', 'config');
  return u;
}

export class BirClient {
  private readonly base: URL;
  private readonly birKey: KeyObject;
  private session: BirSession | null = null;

  constructor(
    private readonly cfg: BirClientConfig,
    private readonly deps: {
      now?: () => Date;
      fetchImpl?: Fetch;
      /** Told after each new login, so the key that signs BIR's callbacks can be kept (callback.ts). */
      onSession?: (s: BirSession) => void | Promise<void>;
    } = {},
  ) {
    this.base = checkBaseUrl(cfg.baseUrl);
    this.birKey = createPublicKey(cfg.birPublicKeyPem);
  }

  private now(): Date {
    return this.deps.now ? this.deps.now() : new Date();
  }

  /** Path part of the URL (HMAC covers it), under any path in the configured address. */
  private path(rest: string): string {
    return `${this.base.pathname.replace(/\/$/, '')}/api${rest}`;
  }

  private async call(
    method: 'GET' | 'POST',
    rest: string,
    key: string,
    body: unknown,
    authToken?: string,
  ): Promise<unknown> {
    const path = this.path(rest);
    const url = new URL(path, this.base.origin);
    // Never leave the configured address, whatever a path or redirect says.
    if (url.origin !== this.base.origin)
      throw new BirError('Refused: not the BIR address', 'config');
    const datetime = phDatetime(this.now());
    const headers: Record<string, string> = {
      accept: 'application/json',
      accreditationId: this.cfg.accreditationId,
      applicationId: this.cfg.applicationId,
      datetime,
      authorization: hmacHeader(key, datetime, method, url.pathname),
    };
    if (authToken) headers.authToken = authToken;
    const init: RequestInit = {
      method,
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(this.cfg.timeoutMs ?? 30_000),
    };
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    let res: Response;
    try {
      res = await (this.deps.fetchImpl ?? fetch)(url, init);
    } catch (e) {
      const timedOut = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
      // The message never includes the request: it holds credentials.
      const error = new BirError(
        timedOut ? 'BIR did not answer in time' : 'Could not reach BIR',
        timedOut ? 'timeout' : 'network',
      );
      error.notSent = neverConnected(e);
      throw error;
    }
    const text = await res.text().catch(() => '');
    type Body = { data?: unknown; errorCode?: unknown; errorMessage?: unknown };
    const json = ((): Body | null => {
      try {
        return JSON.parse(text) as Body | null;
      } catch {
        return null;
      }
    })();
    if (!res.ok) {
      const code = typeof json?.errorCode === 'string' ? json.errorCode : undefined;
      if (res.status >= 500 && !code)
        throw new BirError(`BIR error ${res.status}`, 'network', undefined, res.status);
      throw new BirError(
        code ? `BIR refused the request (${code})` : `BIR answered ${res.status}`,
        code ? 'request' : 'protocol',
        code,
        res.status,
      );
    }
    if (!json || typeof json.data !== 'string')
      throw new BirError('BIR answer has no data', 'protocol');
    return json.data;
  }

  /** Logs in unless a session with enough life is held. `force` always asks. */
  async login(force = false): Promise<BirSession> {
    const s = this.session;
    if (!force && s && s.expiresAt.getTime() - this.now().getTime() > TOKEN_RENEW_MARGIN_MS)
      return s;
    try {
      return await this.signIn();
    } catch (e) {
      // Signing in carries no document: whatever went wrong, nothing was submitted.
      if (e instanceof BirError) e.notSent = true;
      throw e;
    }
  }

  private async signIn(): Promise<BirSession> {
    const authKey = randomAuthKey();
    const data = publicEncrypt(
      { key: this.birKey, padding: constants.RSA_PKCS1_PADDING },
      Buffer.from(
        JSON.stringify({ userId: this.cfg.userId, password: this.cfg.password, authKey }),
        'utf8',
      ),
    ).toString('base64');
    const reply = (await this.call('POST', '/authentication', this.cfg.appKey, {
      data,
      forceRefreshToken: false,
    })) as string;
    const p = parseReply(() => aesDecrypt(authKey, reply)) as {
      authToken?: unknown;
      sessionKey?: unknown;
      tokenExpiry?: unknown;
    };
    const expiresAt = typeof p.tokenExpiry === 'string' ? parsePhDatetime(p.tokenExpiry) : null;
    if (typeof p.authToken !== 'string' || typeof p.sessionKey !== 'string' || !expiresAt) {
      throw new BirError('BIR login answer is not what was expected', 'protocol');
    }
    this.session = { authToken: p.authToken, sessionKey: p.sessionKey, expiresAt };
    try {
      await this.deps.onSession?.(this.session);
    } catch {
      // Keeping the key is for callbacks only; sending goes on without it.
    }
    return this.session;
  }

  /** Runs a call that needs the session; logs in again once if BIR says the token is no good (E03). */
  private async withSession<T>(fn: (s: BirSession) => Promise<T>): Promise<T> {
    try {
      return await fn(await this.login());
    } catch (e) {
      if (e instanceof BirError && e.code === 'E03') {
        this.session = null;
        return fn(await this.login(true));
      }
      throw e;
    }
  }

  /** A new submit ID. Store it before calling `submit`, so a lost reply can be asked about. */
  newSubmitId(): string {
    return newSubmitId(this.cfg.accreditationId, this.now());
  }

  /** Signs and encrypts 1 to 100 e-documents (objects) and sends them as one batch. */
  submit(submitId: string, documents: readonly unknown[]): Promise<SubmitReceipt> {
    if (documents.length < 1 || documents.length > MAX_DOCS_PER_SUBMIT) {
      throw new RangeError(`A batch holds 1 to ${MAX_DOCS_PER_SUBMIT} documents`);
    }
    const jws = documents.map((d) => signDocument(d, this.cfg.signingKey, this.cfg.eisKeyId));
    return this.withSession(async (s) => {
      const reply = (await this.call(
        'POST',
        '/invoices',
        s.sessionKey,
        { submitId, eisKeyId: this.cfg.eisKeyId, data: aesEncrypt(s.sessionKey, jws.join(',')) },
        s.authToken,
      )) as string;
      const p = parseReply(() => aesDecrypt(s.sessionKey, reply)) as {
        refSubmitId?: unknown;
        ackId?: unknown;
        message?: unknown;
      };
      if (typeof p.ackId !== 'string')
        throw new BirError('BIR receipt is not what was expected', 'protocol');
      return {
        submitId: typeof p.refSubmitId === 'string' ? p.refSubmitId : submitId,
        ackId: p.ackId,
        message: typeof p.message === 'string' ? p.message : '',
      };
    });
  }

  /** Asks for the result of a batch. Safe to repeat. */
  inquire(submitId: string): Promise<InquiryResult> {
    if (!/^[0-9A-Za-z-]{1,64}$/.test(submitId)) throw new RangeError('Not a submit ID');
    return this.withSession(async (s) => {
      const reply = (await this.call(
        'GET',
        `/invoices/${submitId}/result`,
        s.sessionKey,
        undefined,
        s.authToken,
      )) as string;
      const p = parseReply(() => aesDecrypt(s.sessionKey, reply)) as {
        processStatusCode?: unknown;
        failReasonCode?: unknown;
        processedDocuments?: unknown;
      };
      if (p.processStatusCode === '02') return { state: 'processing', submitId };
      if (p.processStatusCode === '03') {
        return { state: 'unknown', submitId, reason: text(p.failReasonCode) || 'unknown' };
      }
      if (p.processStatusCode !== '01' || !Array.isArray(p.processedDocuments)) {
        throw new BirError('BIR result is not what was expected', 'protocol');
      }
      const documents = (p.processedDocuments as Array<Record<string, unknown>>).map((d) => ({
        eisUniqueId: text(d.invoiceUid),
        code: text(d.resultStatusCode),
        description: text(d.description),
      }));
      return { state: 'completed', submitId, documents };
    });
  }
}

/**
 * True when the request never left this machine: the name had no address, or no connection was
 * made. With several addresses every one must have failed that way.
 */
function neverConnected(e: unknown): boolean {
  const cause = e instanceof Error ? e.cause : undefined;
  const causes: unknown[] = cause instanceof AggregateError ? cause.errors : [cause];
  return (
    causes.length > 0 &&
    causes.every((c) => {
      const x = c as { syscall?: unknown; code?: unknown } | null | undefined;
      return (
        x?.syscall === 'connect' ||
        x?.syscall === 'getaddrinfo' ||
        x?.code === 'UND_ERR_CONNECT_TIMEOUT'
      );
    })
  );
}

/** A string or number as text; anything else (an object, null) as empty. */
function text(v: unknown): string {
  return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';
}

function parseReply(decrypt: () => string): unknown {
  try {
    return JSON.parse(decrypt()) as unknown;
  } catch {
    throw new BirError('BIR answer could not be read', 'protocol');
  }
}
