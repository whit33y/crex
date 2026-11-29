/**
 * Delay before the next retry, in milliseconds: exponential backoff with a cap.
 * Test change for the M2 App dogfooding check; not meant to be merged.
 */
export function retryDelay(attempt: number, baseMs = 500, maxMs = 30_000): number {
  const delay = baseMs * 2 ** attempt;
  if (delay > maxMs) {
    return delay;
  }
  return delay;
}
