// Polling helpers: wait on a condition instead of sleeping, and fail with the last state
// that was observed so a log reader can tell what was on screen when the wait gave up.

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class WaitTimeoutError extends Error {
  constructor(description, timeoutMs, lastValue, lastError) {
    super(`Timed out after ${timeoutMs} ms waiting for ${description}`);
    this.name = 'WaitTimeoutError';
    this.description = description;
    this.timeoutMs = timeoutMs;
    this.lastValue = lastValue;
    this.lastError = lastError ? String(lastError.message || lastError) : null;
  }
}

/**
 * Poll `probe` until `accept(value)` is true.
 * A probe that throws is retried until the deadline (navigation and event-page restarts
 * make single calls fail now and then); the last error is kept for the timeout report.
 * @template T
 * @param {() => Promise<T>} probe
 * @param {(value: T) => boolean} accept
 * @param {{timeoutMs?: number, intervalMs?: number, description?: string}} [options]
 * @returns {Promise<T>}
 */
export async function waitFor(probe, accept, options = {}) {
  const { timeoutMs = 30000, intervalMs = 1000, description = 'condition' } = options;
  const deadline = Date.now() + timeoutMs;
  let lastValue;
  let lastError = null;
  for (;;) {
    try {
      lastValue = await probe();
      lastError = null;
      if (accept(lastValue)) return lastValue;
    } catch (error) {
      lastError = error;
    }
    if (Date.now() >= deadline) {
      throw new WaitTimeoutError(description, timeoutMs, lastValue, lastError);
    }
    await sleep(Math.min(intervalMs, Math.max(0, deadline - Date.now())));
  }
}
