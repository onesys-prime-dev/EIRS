/**
 * Fake BIR EIS server (execution-plan S0.9). Follows BIR's API Guide v2.3 as far as it is known;
 * every guess is an [A-n] assumption in docs/fake-bir-assumptions.md.
 *
 * Never run in production. It binds to loopback only, and its /__control API lets tests switch
 * scenarios: accept, reject, time out, lose the reply after storing, or fail with E99.
 */
import {
  constants,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  privateDecrypt,
  type KeyObject,
} from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { compactVerify, decodeProtectedHeader } from './jws.js';
import {
  AUTHKEY_RE,
  CALLBACK_PATH,
  CLOCK_WINDOW_MS,
  H,
  MAX_DOCS_PER_SUBMIT,
  PATHS,
  PROCESS,
  REQUEST_ERRORS,
  RESULT_CODES,
  SANDBOX_INTERVAL_MS,
  SUBMIT_ID_RE,
  TOKEN_TTL_MS,
  aesDecrypt,
  aesEncrypt,
  hmacHeader,
  newAckId,
  parsePhDatetime,
  phDatetime,
  randomKey32,
  type RequestErrorCode,
  type ResultCode,
} from './protocol.js';
import { validateDocument, type EDocument } from './validate.js';

export interface FakeApplication {
  accreditationId: string;
  applicationId: string;
  /** Application secret key from the portal: HMAC key for the authentication call. */
  appKey: string;
  userId: string;
  password: string;
  /** Taxpayer's signing public keys by eisKeyId (JWS kid). */
  eisKeys: Map<string, KeyObject>;
  callbackBaseUrl?: string;
}

export type ModeKind = 'accept' | 'reject' | 'timeout' | 'lose-reply' | 'error';
export type ModeTarget = 'all' | 'auth' | 'invoices' | 'inquiry';

export interface Mode {
  kind: ModeKind;
  target: ModeTarget;
  /** For 'reject': the result code every document gets. */
  rejectCode: ResultCode;
  /** Number of matching calls affected; then back to 'accept'. Undefined = until changed. */
  times?: number;
}

export interface FakeBirOptions {
  applications: FakeApplication[];
  registeredTins: string[];
  /** BIR's RSA private key (PKCS#8 PEM). Generated if omitted. */
  birPrivateKeyPem?: string;
  /** 0 turns the sandbox throttle off (tests). Default 10 s, as BIR's sandbox. */
  sandboxIntervalMs?: number;
  /** null: submissions stay "in processing" until POST /__control/process. Default 0 (at once). */
  autoProcessMs?: number | null;
  /** Accept debit memos (02)? Off: JSON v2.1 drops them [A-6]. */
  allowDebitMemo?: boolean;
  maxBodyBytes?: number;
  log?: (line: string) => void;
}

interface SessionState {
  applicationId: string;
  sessionKey: string;
  expiresAt: number;
}

interface SubmittedDoc {
  jws: string;
  payload: EDocument | null;
  signatureOk: boolean;
  eisUniqueId: string;
  result?: ResultCode;
}

interface Submission {
  submitId: string;
  applicationId: string;
  ackId: string;
  receivedAt: Date;
  status: (typeof PROCESS)[keyof typeof PROCESS];
  docs: SubmittedDoc[];
}

export interface CallbackRecord {
  url: string;
  submitId: string;
  status?: number;
  error?: string;
}

class RequestError extends Error {
  constructor(
    readonly code: RequestErrorCode,
    readonly http: number,
  ) {
    super(REQUEST_ERRORS[code]);
  }
}

const ACCEPT: Mode = { kind: 'accept', target: 'all', rejectCode: 'SYN004' };

export class FakeBir {
  readonly server: Server;
  private readonly apps = new Map<string, FakeApplication>();
  private readonly sessions = new Map<string, SessionState>();
  private readonly submissions = new Map<string, Submission>();
  private readonly registered = new Map<string, string>();
  private readonly registeredTins: Set<string>;
  private readonly lastCall = new Map<string, number>();
  private readonly openSockets = new Set<Socket>();
  private readonly pendingForced = new Map<string, ResultCode>();
  private readonly birPrivateKey: KeyObject;
  readonly birPublicKeyPem: string;
  readonly callbacks: CallbackRecord[] = [];
  private mode: Mode = { ...ACCEPT };
  private clockOffsetMs = 0;
  private sandboxIntervalMs: number;
  private autoProcessMs: number | null;
  private readonly docTypes: Set<string>;
  private readonly maxBodyBytes: number;
  private readonly log: (line: string) => void;

  constructor(opts: FakeBirOptions) {
    for (const a of opts.applications) this.apps.set(a.applicationId, a);
    this.registeredTins = new Set(opts.registeredTins);
    if (opts.birPrivateKeyPem) {
      this.birPrivateKey = createPrivateKey(opts.birPrivateKeyPem);
    } else {
      this.birPrivateKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
    }
    this.birPublicKeyPem = createPublicKey(this.birPrivateKey)
      .export({ type: 'spki', format: 'pem' })
      .toString();
    this.sandboxIntervalMs = opts.sandboxIntervalMs ?? SANDBOX_INTERVAL_MS;
    this.autoProcessMs = opts.autoProcessMs === undefined ? 0 : opts.autoProcessMs;
    this.docTypes = new Set(opts.allowDebitMemo ? ['01', '02', '03'] : ['01', '03']);
    this.maxBodyBytes = opts.maxBodyBytes ?? 20 * 1024 * 1024;
    this.log = opts.log ?? (() => undefined);
    this.server = createServer((req, res) => {
      this.handle(req, res).catch((e: unknown) => {
        this.log(`internal error: ${e instanceof Error ? e.message : String(e)}`);
        if (!res.headersSent) sendError(res, new RequestError('E99', 500));
      });
    });
    this.server.on('connection', (s) => {
      this.openSockets.add(s);
      s.on('close', () => this.openSockets.delete(s));
    });
  }

  /** Listens on loopback only. Port 0 picks a free port. */
  async listen(port: number): Promise<number> {
    await new Promise<void>((resolve) => this.server.listen(port, '127.0.0.1', resolve));
    return (this.server.address() as AddressInfo).port;
  }

  async close(): Promise<void> {
    for (const s of this.openSockets) s.destroy();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private now(): Date {
    return new Date(Date.now() + this.clockOffsetMs);
  }

  // ───────────────────────── routing ─────────────────────────

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://fake-bir.local');
    const path = url.pathname;
    const method = req.method ?? 'GET';
    this.log(`${method} ${path}`);

    if (path.startsWith('/__control/')) return this.control(method, path, req, res);
    if (method === 'GET' && path === '/health') return sendJson(res, 200, { status: 'ok' });

    let target: Exclude<ModeTarget, 'all'> | null = null;
    let inquiryId: string | undefined;
    if (method === 'POST' && PATHS.auth.test(path)) target = 'auth';
    else if (method === 'POST' && PATHS.invoices.test(path)) target = 'invoices';
    else {
      const m = PATHS.inquiry.exec(path);
      if (method === 'GET' && m) {
        target = 'inquiry';
        inquiryId = m[2];
      }
    }
    if (!target) return sendJson(res, 404, { errorCode: 'NOT_FOUND', errorMessage: 'Not found' });

    const mode = this.takeMode(target);
    if (mode.kind === 'timeout') return; // never answer; the client must time out
    if (mode.kind === 'error') return sendError(res, new RequestError('E99', 500));

    try {
      const body = method === 'GET' ? '' : await readBody(req, this.maxBodyBytes);
      let reply: { key: string; payload: unknown };
      if (target === 'auth') reply = this.authenticate(req, method, path, body);
      else if (target === 'invoices') reply = this.submit(req, method, path, body, mode);
      else reply = this.inquire(req, method, path, inquiryId!);

      if (mode.kind === 'lose-reply') {
        // Stored and processed, but the reply never arrives (system-design §8.2 "unknown" case).
        res.socket?.destroy();
        return;
      }
      sendJson(res, 200, { data: aesEncrypt(reply.key, JSON.stringify(reply.payload)) });
    } catch (e) {
      if (e instanceof RequestError) return sendError(res, e);
      throw e;
    }
  }

  private takeMode(target: Exclude<ModeTarget, 'all'>): Mode {
    const m = this.mode;
    if (m.kind === 'accept' || (m.target !== 'all' && m.target !== target)) return ACCEPT;
    if (m.times !== undefined) {
      m.times -= 1;
      if (m.times <= 0) this.mode = { ...ACCEPT };
    }
    return m;
  }

  // ───────────────────────── common header checks ─────────────────────────

  private checkHeaders(
    req: IncomingMessage,
    method: string,
    path: string,
    keyFor: (app: FakeApplication) => string,
  ): FakeApplication {
    const accreditationId = header(req, H.accreditationId);
    const applicationId = header(req, H.applicationId);
    const app = applicationId ? this.apps.get(applicationId) : undefined;
    if (!app) throw new RequestError('E02', 401);
    if (accreditationId !== app.accreditationId) throw new RequestError('E01', 401);

    const dt = header(req, H.datetime);
    const when = dt ? parsePhDatetime(dt) : null;
    if (!when || Math.abs(when.getTime() - this.now().getTime()) > CLOCK_WINDOW_MS) {
      throw new RequestError('E05', 401);
    }
    const expected = hmacHeader(keyFor(app), dt!, method, path);
    const got = header(req, H.authorization);
    if (!got || !constantTimeEqual(got, expected)) throw new RequestError('E04', 401);

    if (this.sandboxIntervalMs > 0) {
      const last = this.lastCall.get(app.applicationId);
      const now = this.now().getTime();
      if (last !== undefined && now - last < this.sandboxIntervalMs)
        throw new RequestError('E19', 429);
      this.lastCall.set(app.applicationId, now);
    }
    return app;
  }

  private session(req: IncomingMessage): SessionState {
    const token = header(req, H.authToken);
    const s = token ? this.sessions.get(token) : undefined;
    if (!s || s.expiresAt <= this.now().getTime()) throw new RequestError('E03', 401);
    return s;
  }

  // ───────────────────────── authentication ─────────────────────────

  private authenticate(
    req: IncomingMessage,
    method: string,
    path: string,
    body: string,
  ): { key: string; payload: unknown } {
    const app = this.checkHeaders(req, method, path, (a) => a.appKey);
    const parsed = parseJson(body) as { data?: unknown; forceRefreshToken?: unknown } | null;
    if (!parsed || typeof parsed.data !== 'string') throw new RequestError('E11', 400);

    let creds: { userId?: unknown; password?: unknown; authKey?: unknown } | null;
    try {
      const plain = privateDecrypt(
        { key: this.birPrivateKey, padding: constants.RSA_PKCS1_PADDING },
        Buffer.from(parsed.data, 'base64'),
      );
      creds = parseJson(plain.toString('utf8')) as typeof creds;
    } catch {
      throw new RequestError('E21', 400);
    }
    if (!creds) throw new RequestError('E22', 400);
    if (typeof creds.authKey !== 'string' || !AUTHKEY_RE.test(creds.authKey)) {
      throw new RequestError('E24', 400);
    }
    if (creds.userId !== app.userId || creds.password !== app.password) {
      throw new RequestError('E23', 401);
    }

    // Reuse an unexpired token unless a refresh is forced (guide: "no need to call this API
    // again unless it expires").
    const now = this.now().getTime();
    let token: string | undefined;
    let state: SessionState | undefined;
    if (parsed.forceRefreshToken !== true) {
      for (const [t, s] of this.sessions) {
        if (s.applicationId === app.applicationId && s.expiresAt > now) {
          token = t;
          state = s;
        }
      }
    }
    if (!token || !state) {
      token =
        randomKey32().replace(/[^A-Za-z0-9]/g, 'x') + randomKey32().replace(/[^A-Za-z0-9]/g, 'y');
      state = {
        applicationId: app.applicationId,
        sessionKey: randomKey32(),
        expiresAt: now + TOKEN_TTL_MS,
      };
      this.sessions.set(token, state);
    }
    return {
      key: creds.authKey,
      payload: {
        authToken: token,
        sessionKey: state.sessionKey,
        tokenExpiry: phDatetime(new Date(state.expiresAt)),
      },
    };
  }

  // ───────────────────────── invoice issuance ─────────────────────────

  private submit(
    req: IncomingMessage,
    method: string,
    path: string,
    body: string,
    mode: Mode,
  ): { key: string; payload: unknown } {
    const s = this.session(req);
    const app = this.checkHeaders(req, method, path, () => s.sessionKey);
    if (app.applicationId !== s.applicationId) throw new RequestError('E03', 401);

    const parsed = parseJson(body) as {
      submitId?: unknown;
      eisKeyId?: unknown;
      data?: unknown;
    } | null;
    if (!parsed || typeof parsed.submitId !== 'string' || typeof parsed.data !== 'string') {
      throw new RequestError('E11', 400);
    }
    const sid = SUBMIT_ID_RE.exec(parsed.submitId);
    if (!sid || sid[1] !== app.accreditationId) throw new RequestError('E15', 400);
    if (this.submissions.has(parsed.submitId)) throw new RequestError('E14', 409);
    if (typeof parsed.eisKeyId !== 'string' || !app.eisKeys.has(parsed.eisKeyId)) {
      throw new RequestError('E12', 400);
    }

    let plain: string;
    try {
      plain = aesDecrypt(s.sessionKey, parsed.data);
    } catch {
      throw new RequestError('E21', 400);
    }
    const parts = plain.split(',').filter((p) => p.length > 0);
    if (parts.length < 1 || parts.length > MAX_DOCS_PER_SUBMIT) throw new RequestError('E22', 400);

    const docs: SubmittedDoc[] = parts.map((jws) => {
      let payload: EDocument | null = null;
      let signatureOk = false;
      try {
        const kid = decodeProtectedHeader(jws).kid;
        const key = app.eisKeys.get(typeof kid === 'string' ? kid : (parsed.eisKeyId as string));
        if (key) {
          const verified = compactVerify(jws, key);
          signatureOk = verified !== null;
          payload = verified ? (parseJson(verified) as EDocument | null) : null;
        }
      } catch {
        signatureOk = false;
      }
      const eisUniqueId = typeof payload?.EisUniqueId === 'string' ? payload.EisUniqueId : '';
      return { jws, payload, signatureOk, eisUniqueId };
    });

    const submission: Submission = {
      submitId: parsed.submitId,
      applicationId: app.applicationId,
      ackId: newAckId(this.now()),
      receivedAt: this.now(),
      status: PROCESS.processing,
      docs,
    };
    this.submissions.set(submission.submitId, submission);
    const forced = mode.kind === 'reject' ? mode.rejectCode : undefined;
    if (this.autoProcessMs === 0) this.process(submission, forced);
    else if (this.autoProcessMs !== null) {
      setTimeout(() => this.process(submission, forced), this.autoProcessMs).unref();
    } else if (forced) {
      this.pendingForced.set(submission.submitId, forced);
    }

    return {
      key: s.sessionKey,
      payload: {
        refSubmitId: submission.submitId,
        ackId: submission.ackId,
        message:
          'Transmission has been successfully processed. EIS will process the final registration within the next business day.',
      },
    };
  }

  /** Final registration ("within the next business day"). */
  private process(sub: Submission, forced?: ResultCode): void {
    if (sub.status !== PROCESS.processing) return;
    const app = this.apps.get(sub.applicationId)!;
    for (const d of sub.docs) {
      if (forced) d.result = forced;
      else if (!d.signatureOk) d.result = 'SYN002';
      else if (!d.payload) d.result = 'SYN004';
      else {
        d.result = validateDocument(
          d.payload,
          {
            accreditationId: app.accreditationId,
            registeredTins: this.registeredTins,
            registered: this.registered,
            docTypes: this.docTypes,
          },
          sub.receivedAt,
        );
      }
      if (d.result === 'SUC001' && d.payload?.CorrYN === 'N') {
        this.registered.set(d.eisUniqueId, String(d.payload.SellerTin));
      }
    }
    sub.status = PROCESS.completed;
    if (app.callbackBaseUrl) void this.sendCallback(app, sub);
  }

  // ───────────────────────── inquiry ─────────────────────────

  private inquire(
    req: IncomingMessage,
    method: string,
    path: string,
    submitId: string,
  ): { key: string; payload: unknown } {
    const s = this.session(req);
    const app = this.checkHeaders(req, method, path, () => s.sessionKey);
    if (app.applicationId !== s.applicationId) throw new RequestError('E03', 401);
    if (!SUBMIT_ID_RE.test(submitId)) throw new RequestError('E15', 400);
    const sub = this.submissions.get(submitId);
    if (!sub || sub.applicationId !== app.applicationId) {
      return {
        key: s.sessionKey,
        payload: { submitId, processStatusCode: PROCESS.failed, failReasonCode: 'FRS001' },
      };
    }
    return { key: s.sessionKey, payload: resultPayload(sub) };
  }

  private async sendCallback(app: FakeApplication, sub: Submission): Promise<void> {
    const url = new URL(CALLBACK_PATH, app.callbackBaseUrl).toString();
    const record: CallbackRecord = { url, submitId: sub.submitId };
    this.callbacks.push(record);
    const session = [...this.sessions.values()].find((x) => x.applicationId === app.applicationId);
    if (!session) {
      record.error = 'no session key';
      return;
    }
    const dt = phDatetime(this.now());
    try {
      const r = await fetch(url, {
        method: 'PUT',
        headers: {
          'content-type': 'application/json',
          accreditationId: app.accreditationId,
          applicationId: app.applicationId,
          datetime: dt,
          authorization: hmacHeader(session.sessionKey, dt, 'PUT', new URL(url).pathname),
        },
        body: JSON.stringify({
          data: aesEncrypt(session.sessionKey, JSON.stringify(resultPayload(sub))),
        }),
        signal: AbortSignal.timeout(10_000),
      });
      record.status = r.status;
    } catch (e) {
      record.error = e instanceof Error ? e.message : String(e);
    }
  }

  // ───────────────────────── control API (tests and developers) ─────────────────────────

  private async control(
    method: string,
    path: string,
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const body = method === 'GET' ? null : parseJson(await readBody(req, 1024 * 1024));
    const b = (body ?? {}) as Record<string, unknown>;

    if (method === 'GET' && path === '/__control/state') {
      return sendJson(res, 200, {
        mode: this.mode,
        sandboxIntervalMs: this.sandboxIntervalMs,
        autoProcessMs: this.autoProcessMs,
        clockOffsetMs: this.clockOffsetMs,
        submissions: [...this.submissions.values()].map(resultPayload),
        registered: [...this.registered.keys()],
        callbacks: this.callbacks,
      });
    }
    if (method === 'GET' && path === '/__control/public-key') {
      res.writeHead(200, { 'content-type': 'application/x-pem-file' });
      res.end(this.birPublicKeyPem);
      return;
    }
    if (method === 'POST' && path === '/__control/mode') {
      const kind = b.kind as ModeKind;
      if (!['accept', 'reject', 'timeout', 'lose-reply', 'error'].includes(kind)) {
        return sendJson(res, 400, { error: 'kind must be accept|reject|timeout|lose-reply|error' });
      }
      const target = (b.target as ModeTarget | undefined) ?? 'all';
      if (!['all', 'auth', 'invoices', 'inquiry'].includes(target)) {
        return sendJson(res, 400, { error: 'target must be all|auth|invoices|inquiry' });
      }
      const rejectCode = (b.rejectCode as ResultCode | undefined) ?? 'SYN004';
      if (!(rejectCode in RESULT_CODES)) return sendJson(res, 400, { error: 'unknown rejectCode' });
      const times = typeof b.times === 'number' && b.times > 0 ? b.times : undefined;
      this.mode = { kind, target, rejectCode, ...(times ? { times } : {}) };
      return sendJson(res, 200, { mode: this.mode });
    }
    if (method === 'POST' && path === '/__control/settings') {
      if (typeof b.sandboxIntervalMs === 'number') this.sandboxIntervalMs = b.sandboxIntervalMs;
      if (b.autoProcessMs === null || typeof b.autoProcessMs === 'number') {
        this.autoProcessMs = b.autoProcessMs;
      }
      if (typeof b.clockOffsetMs === 'number') this.clockOffsetMs = b.clockOffsetMs;
      return sendJson(res, 200, {
        sandboxIntervalMs: this.sandboxIntervalMs,
        autoProcessMs: this.autoProcessMs,
        clockOffsetMs: this.clockOffsetMs,
      });
    }
    if (method === 'POST' && path === '/__control/process') {
      let n = 0;
      for (const sub of this.submissions.values()) {
        if (sub.status === PROCESS.processing) {
          this.process(sub, this.pendingForced.get(sub.submitId));
          this.pendingForced.delete(sub.submitId);
          n++;
        }
      }
      return sendJson(res, 200, { processed: n });
    }
    if (method === 'POST' && path === '/__control/tins') {
      if (typeof b.tin !== 'string' || !/^\d{9}$/.test(b.tin)) {
        return sendJson(res, 400, { error: 'tin must be 9 digits' });
      }
      this.registeredTins.add(b.tin);
      return sendJson(res, 200, { registeredTins: [...this.registeredTins] });
    }
    const cb = /^\/__control\/apps\/([^/]+)\/callback$/.exec(path);
    if (method === 'POST' && cb) {
      const app = this.apps.get(decodeURIComponent(cb[1]!));
      if (!app) return sendJson(res, 404, { error: 'unknown application' });
      if (b.url === null) delete app.callbackBaseUrl;
      else if (typeof b.url === 'string' && /^https?:\/\//.test(b.url)) app.callbackBaseUrl = b.url;
      else return sendJson(res, 400, { error: 'url must be http(s) or null' });
      return sendJson(res, 200, { callbackBaseUrl: app.callbackBaseUrl ?? null });
    }
    if (method === 'POST' && path === '/__control/reset') {
      this.sessions.clear();
      this.submissions.clear();
      this.registered.clear();
      this.lastCall.clear();
      this.pendingForced.clear();
      this.callbacks.length = 0;
      this.mode = { ...ACCEPT };
      this.clockOffsetMs = 0;
      return sendJson(res, 200, { reset: true });
    }
    return sendJson(res, 404, { error: 'unknown control route' });
  }
}

// ───────────────────────── helpers ─────────────────────────

function resultPayload(sub: Submission) {
  if (sub.status === PROCESS.processing) {
    return { submitId: sub.submitId, processStatusCode: PROCESS.processing };
  }
  const ok = sub.docs.filter((d) => d.result === 'SUC001').length;
  return {
    submitId: sub.submitId,
    processStatusCode: sub.status,
    totalCountQuantity: sub.docs.length,
    successCountQuantity: ok,
    failCountQuantity: sub.docs.length - ok,
    processedDocuments: sub.docs.map((d) => ({
      invoiceUid: d.eisUniqueId,
      resultStatusCode: d.result,
      description: d.result ? RESULT_CODES[d.result] : '',
    })),
  };
}

function header(req: IncomingMessage, name: string): string | undefined {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
}

function constantTimeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i]! ^ y[i]!;
  return diff === 0;
}

function parseJson(s: string): unknown {
  try {
    return JSON.parse(s) as unknown;
  } catch {
    return null;
  }
}

async function readBody(req: IncomingMessage, limit: number): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const b = chunk as Buffer;
    size += b.length;
    if (size > limit) throw new RequestError('E11', 413);
    chunks.push(b);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const s = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(s),
  });
  res.end(s);
}

function sendError(res: ServerResponse, e: RequestError): void {
  sendJson(res, e.http, { errorCode: e.code, errorMessage: e.message });
}
