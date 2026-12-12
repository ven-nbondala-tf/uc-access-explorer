// Concurrency limit (3 parallel calls at most) and retry on HTTP 429.
import { AsyncLocalStorage } from "node:async_hooks";

export class Limiter {
  private active = 0;
  private queue: Array<() => void> = [];
  constructor(private readonly max = 3) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      this.queue.shift()?.();
    }
  }
}

// The HTTP status of an SDK error. The SDK nests it under httpErr, so a check of the top level alone
// misses it (found when a burst of calls returned 429 and was never retried).
export function statusOf(err: unknown): number | undefined {
  const e = err as { status?: number; statusCode?: number; httpErr?: { statusCode?: number; status?: number } } | undefined;
  return e?.statusCode ?? e?.status ?? e?.httpErr?.statusCode ?? e?.httpErr?.status;
}

export function isRateLimited(err: unknown): boolean {
  const e = err as { message?: string } | undefined;
  if (!e) return false;
  if (statusOf(err) === 429) return true;
  return /\b429\b|too many requests|rate.?limit/i.test(e.message ?? "");
}

export interface RetryOptions {
  retries?: number;
  baseDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  onRetry?: () => void;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function withRetry<T>(fn: () => Promise<T>, opts: RetryOptions = {}): Promise<T> {
  const retries = opts.retries ?? 5;
  const base = opts.baseDelayMs ?? 500;
  const sleep = opts.sleep ?? defaultSleep;
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (!isRateLimited(err) || attempt >= retries) throw err;
      opts.onRetry?.();
      // Exponential backoff with jitter.
      await sleep(base * 2 ** attempt + Math.random() * base);
    }
  }
}

// One shared limiter for every Databricks call the server makes.
export const limiter = new Limiter(3);

// Counters shown by the index status route, kept per scope so a live check made while the index builds
// does not count as part of the build. Counts only.
export type Scope = "index" | "secrets" | "verify" | "live";
export interface ScopeStats { calls: number; retries: number; failed: number }
const fresh = (): ScopeStats => ({ calls: 0, retries: 0, failed: 0 });
export const scopeStats: Record<Scope | "other", ScopeStats> = { index: fresh(), secrets: fresh(), verify: fresh(), live: fresh(), other: fresh() };
const scopeStore = new AsyncLocalStorage<Scope>();

// Everything awaited inside fn is counted under this scope.
export function inScope<T>(scope: Scope, fn: () => Promise<T>): Promise<T> {
  return scopeStore.run(scope, fn);
}
export function resetScope(scope: Scope) { Object.assign(scopeStats[scope], fresh()); }

// A call is counted once, however many times it was retried. "failed" is a call that still failed after
// its retries, for any reason (HTTP 429 after the last retry, 403, 500, a network error).
export function call<T>(fn: () => Promise<T>): Promise<T> {
  const s = scopeStats[scopeStore.getStore() ?? "other"];
  return limiter.run(async () => {
    s.calls++;
    try {
      return await withRetry(fn, { onRetry: () => { s.retries++; } });
    } catch (e) {
      s.failed++;
      throw e;
    }
  });
}
