import { setTimeout as delay } from "node:timers/promises";
import { ProviderError } from "./providers.ts";

export interface RetryOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
  /** A Retry-After longer than this fails the call instead of stalling the job. */
  maxDelayMs?: number;
  sleep?: (ms: number) => Promise<unknown>;
}

export async function withRetry<T>(call: () => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const { maxAttempts = 4, baseDelayMs = 500, maxDelayMs = 60_000, sleep = delay } = options;
  for (let attempt = 1; ; attempt++) {
    try {
      return await call();
    } catch (error) {
      const retryable = error instanceof ProviderError && (error.status === 429 || error.status >= 500);
      if (!retryable) throw error;
      const wait = error.retryAfterMs ?? Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
      if (attempt >= maxAttempts || wait > maxDelayMs) {
        throw new Error(`Gave up after ${attempt} attempt(s): ${error.message}`, { cause: error });
      }
      await sleep(wait);
    }
  }
}
