/**
 * Retries a transaction on deadlock or lock-wait time-out. Only for work that is safe to run
 * again from the start (everything inside one database transaction is).
 */
const RETRYABLE = [/\b1213\b/, /\b1205\b/, /deadlock/i, /P2034/];

export function isRetryableTxError(e: unknown): boolean {
  const text =
    e instanceof Error ? `${(e as { code?: string }).code ?? ''} ${e.message}` : String(e);
  return RETRYABLE.some((r) => r.test(text));
}

export async function withTxRetry<T>(run: () => Promise<T>, attempts = 3): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await run();
    } catch (e) {
      if (i >= attempts || !isRetryableTxError(e)) throw e;
      await new Promise((r) => setTimeout(r, 20 * i + Math.floor(Math.random() * 30)));
    }
  }
}
