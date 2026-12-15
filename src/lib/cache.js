// KV cache. KV is *only* a cache here — orders, wallet balances and financial
// records always live in D1 and are re-read from there.

const memory = new Map(); // local dev fallback when KV is unavailable

export function createCache(kv) {
  const hasKv = !!kv;

  async function get(key) {
    try {
      if (hasKv) {
        const v = await kv.get(key);
        if (v !== null && v !== undefined) return v;
      }
    } catch {
      /* fall through to memory */
    }
    return memory.get(key) ?? null;
  }

  async function set(key, value, ttlSeconds = 0) {
    try {
      if (hasKv) {
        const opts = ttlSeconds > 0 ? { expirationTtl: Math.max(60, ttlSeconds) } : {};
        await kv.put(key, value, opts);
      }
    } catch {
      /* ignore */
    }
    memory.set(key, value);
    if (memory.size > 5000) {
      const first = memory.keys().next().value;
      memory.delete(first);
    }
  }

  async function getJson(key, fallback = null) {
    const raw = await get(key);
    if (raw === null) return fallback;
    try {
      return JSON.parse(raw);
    } catch {
      return fallback;
    }
  }

  async function setJson(key, value, ttlSeconds = 0) {
    await set(key, JSON.stringify(value), ttlSeconds);
  }

  async function del(key) {
    memory.delete(key);
    try {
      if (hasKv) await kv.delete(key);
    } catch {
      /* ignore */
    }
  }

  async function delPrefix(prefix) {
    for (const k of [...memory.keys()]) if (k.startsWith(prefix)) memory.delete(k);
    if (!hasKv) return;
    try {
      const list = await kv.list({ prefix });
      const keys = list.keys.map((k) => k.name);
      for (let i = 0; i < keys.length; i += 100) {
        await kv.delete(keys.slice(i, i + 100));
      }
    } catch {
      /* ignore */
    }
  }

  /** Counter with TTL (rate limiting). KV read-modify-write; good enough per-colo. */
  async function incr(key, ttlSeconds) {
    try {
      if (hasKv) {
        const res = await kv.getWithMetadata(key);
        const n = Number(res.value || 0) + 1;
        await kv.put(key, String(n), { expirationTtl: Math.max(60, ttlSeconds) });
        return n;
      }
    } catch {
      /* fall through to memory */
    }
    const n = (Number(memory.get(key)) || 0) + 1;
    memory.set(key, String(n));
    return n;
  }

  return { get, set, getJson, setJson, del, delPrefix, incr };
}

/* ---------- well-known cache keys ---------- */

export const KEYS = {
  catalog: 'cache:v1:catalog',
  homepage: 'cache:v1:homepage',
  settings: 'cache:v1:settings',
  categories: 'cache:v1:categories',
  countries: 'cache:v1:countries',
  products: 'cache:v1:products',
  stats: 'cache:v1:stats',
  rate: (bucket) => `ratelimit:v1:${bucket}`
};
