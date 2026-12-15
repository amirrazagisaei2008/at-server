// Minimal router: method + pattern ("/api/orders/:id") → handler(ctx, params).
// Handlers receive a ctx: { req, env, ctx, db, cache, url, params, user, session }.

import { ApiError } from './errors.js';
import { fail } from './http.js';

export function createRouter() {
  const routes = [];

  function add(method, pattern, handler, meta = {}) {
    const keys = [];
    const regexSrc = pattern
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      .replace(/\\\*/g, '.*')
      .replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, (_m, k) => {
        keys.push(k);
        return '([^/]+)';
      });
    routes.push({
      method: method.toUpperCase(),
      pattern,
      regex: new RegExp(`^${regexSrc}$`),
      keys,
      handler,
      meta
    });
  }

  const api = {
    get: (p, h, m) => add('GET', p, h, m),
    post: (p, h, m) => add('POST', p, h, m),
    put: (p, h, m) => add('PUT', p, h, m),
    patch: (p, h, m) => add('PATCH', p, h, m),
    delete: (p, h, m) => add('DELETE', p, h, m),
    all: (p, h, m) => add('*', p, h, m)
  };

  function match(method, pathname) {
    const m = method.toUpperCase();
    for (const r of routes) {
      if (r.method !== '*' && r.method !== m) continue;
      const found = r.regex.exec(pathname);
      if (found) {
        const params = {};
        r.keys.forEach((k, i) => {
          params[k] = decodeURIComponent(found[i + 1]);
        });
        return { route: r, params };
      }
    }
    return null;
  }

  async function handle(ctx) {
    const { req } = ctx;
    const url = new URL(req.url);
    const pathname = url.pathname;
    const found = match(req.method, pathname);
    if (!found) return null;
    ctx.params = found.params;
    ctx.routeMeta = found.route.meta;
    try {
      const result = await found.route.handler(ctx, found.params);
      if (result instanceof Response) return result;
      return result ?? fail(404, 'پاسخی تولید نشد.');
    } catch (e) {
      if (e instanceof ApiError) return fail(e.status, e.message, e.code, e.extra);
      // D1 / unexpected
      const msg = String(e?.message || e || '');
      console.error('UNHANDLED', pathname, msg, e?.stack || '');
      if (/UNIQUE constraint/i.test(msg)) return fail(409, 'رکورد تکراری است.', 'unique_violation');
      return fail(500, 'خطای داخلی سرور. لطفاً دوباره تلاش کنید.', 'server_error');
    }
  }

  return { ...api, match, handle, routes };
}
