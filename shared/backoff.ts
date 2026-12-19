/** Exponential backoff with jitter: 1s, 2s, 4s ... capped. */
export function backoffDelay(attempt: number, baseMs = 1000, maxMs = 30000, rand = Math.random): number {
  const exp = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt));
  const jitter = exp * 0.2 * rand();
  return Math.round(Math.min(maxMs, exp * 0.9 + jitter));
}
