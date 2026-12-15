// Sliding-window rate limiter on top of KV (memory fallback locally).
// Sensitive endpoints get much stricter budgets than the public catalog.

import { tooMany } from './errors.js';

const WINDOW_DEFAULT = 900; // 15 min

export function createRateLimiter(cache, env) {
  const windowSeconds = Number(env.RATE_LIMIT_WINDOW_SECONDS || WINDOW_DEFAULT);
  const defaultMax = Number(env.RATE_LIMIT_MAX || 600);

  async function hit(key, max, windowSec = windowSeconds) {
    const bucket = Math.floor(Date.now() / (windowSec * 1000));
    const fullKey = `ratelimit:v1:${key}:${bucket}`;
    const n = await cache.incr(fullKey, windowSec * 2);
    return { count: n, limit: max, remaining: Math.max(0, max - n), exceeded: n > max };
  }

  /** Throws 429 when the budget is exhausted. */
  async function enforce(key, max = defaultMax, windowSec = windowSeconds) {
    const r = await hit(key, max, windowSec);
    if (r.exceeded) {
      throw tooMany('تعداد درخواست‌ها بیش از حد مجاز است. لطفاً کمی بعد دوباره تلاش کنید.');
    }
    return r;
  }

  async function reset(key) {
    // best-effort: clear current + previous buckets
    const bucket = Math.floor(Date.now() / (windowSeconds * 1000));
    await cache.del(`ratelimit:v1:${key}:${bucket}`).catch(() => {});
    await cache.del(`ratelimit:v1:${key}:${bucket - 1}`).catch(() => {});
  }

  return {
    windowSeconds,
    defaultMax,
    hit,
    enforce,
    reset,
    /** stricter budgets used by auth routes */
    limits: {
      login: Number(env.LOGIN_RATE_LIMIT_MAX || 10),
      register: 5,
      recover: 3,
      upload: 20,
      mutation: 240
    }
  };
}
