// AT server — Cloudflare Worker entry point.
// Serves the API + the static frontend (Workers Static Assets) from one origin.

import { createRouter } from './lib/router.js';
import { createDb } from './lib/db.js';
import { createCache, KEYS } from './lib/cache.js';
import { createRateLimiter } from './lib/ratelimit.js';
import { fail, json, clientIp } from './lib/http.js';
import { ApiError } from './lib/errors.js';
import { hashPassword } from './lib/security.js';
import { nowIso } from './lib/http.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerUserRoutes } from './routes/user.js';
import { registerStoreRoutes } from './routes/store.js';
import { registerCartRoutes } from './routes/cart.js';
import { registerAdminRoutes } from './routes/admin.js';
import { verifyCsrf } from './lib/security.js';

const router = createRouter();
registerStoreRoutes(router);
registerAuthRoutes(router);
registerUserRoutes(router);
registerCartRoutes(router);
registerAdminRoutes(router);

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'cross-origin-opener-policy': 'same-origin',
  'x-dns-prefetch-control': 'off'
};

function withSecurityHeaders(res, reqUrl) {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) headers.set(k, v);
  let url = null;
  try {
    url = new URL(res.url || reqUrl || 'https://placeholder.invalid');
  } catch {
    url = null;
  }
  const csp = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'", // inline bootstrap only; app code is bundled files
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'"
  ].join('; ');
  if (!res.headers.get('content-security-policy')) headers.set('content-security-policy', csp);
  // HSTS only makes sense behind https (the preview proxy terminates TLS)
  if (url && url.protocol === 'https:') headers.set('strict-transport-security', 'max-age=31536000; includeSubDomains');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

/** First-run admin creation from secrets (never from the client). */
async function bootstrapAdmin(env) {
  if (!env.ADMIN_EMAIL || !env.ADMIN_PASSWORD) return;
  try {
    const db = createDb(env.DB);
    const count = await db.get(`SELECT COUNT(*) AS c FROM users WHERE role = 'admin'`);
    if (Number(count?.c || 0) > 0) return;
    const hash = await hashPassword(env.ADMIN_PASSWORD);
    await db.run(
      `INSERT INTO users (email, password_hash, name, role, status, created_at, updated_at)
       VALUES (?, ?, ?, 'admin', 'active', ?, ?)`,
      [String(env.ADMIN_EMAIL).toLowerCase(), hash, 'مدیر ارشد', nowIso(), nowIso()]
    );
    console.log('BOOTSTRAP: admin account created from secrets');
  } catch (e) {
    console.error('bootstrap failed', e?.message || e);
  }
}

/** Static page routes that must be served by the Worker (not the default 404 asset). */
async function servePage(req, env, pathname) {
  const map = {
    '/admin': '/admin.html',
    '/admin/': '/admin.html',
    '/admin/login': '/admin.html',
    '/': '/index.html',
    '/index': '/index.html',
    '/index.html': '/index.html'
  };
  const target = map[pathname] || (pathname.startsWith('/admin/') ? '/admin.html' : null);
  if (!target) return null;
  const url = new URL(req.url);
  url.pathname = target;
  const assetReq = new Request(url.toString(), {
    method: 'GET',
    headers: { accept: 'text/html' }
  });
  try {
    const res = await env.ASSETS.fetch(assetReq);
    if (res.status === 404) return null;
    const headers = new Headers(res.headers);
    // HTML is the cache-bust entry point: always fresh so it can point at
    // versioned asset URLs (?v=N) after every deploy.
    headers.set('cache-control', 'no-store');
    if (target === '/admin.html') headers.set('robots', 'noindex, nofollow');
    return new Response(res.body, { status: res.status, headers });
  } catch {
    return null;
  }
}

async function handleApi(req, env, ctxWaitUntil) {
  const url = new URL(req.url);
  const db = createDb(env.DB);
  const cache = createCache(env.AT_KV);
  const rateLimiter = createRateLimiter(cache, env);

  const reqCtx = {
    req,
    env,
    url,
    db,
    cache,
    rateLimiter,
    waitUntil: ctxWaitUntil,
    user: null,
    session: null,
    params: {},
    routeMeta: null
  };

  try {
    // 1) rate limit (before any DB work)
    const { rateLimit } = await import('./middleware/ratelimit.js');
    await rateLimit(reqCtx);

    // 2) route match
    const matched = router.match(req.method, url.pathname);
    if (!matched) {
      // maintenance mode for non-admin API (public store stays readable)
      if (url.pathname.startsWith('/api/') && url.pathname !== '/api/health') {
        const settings = await cache.getJson(KEYS.settings, null);
        if (settings?.maintenance_mode && !['/api/auth/login', '/api/auth/login-admin', '/api/admin/bootstrap'].includes(url.pathname)) {
          return fail(503, 'سایت موقتاً در حال تعمیر است. به‌زودی برمی‌گردیم.', 'maintenance');
        }
      }
      return fail(404, 'مسیر API یافت نشد.', 'not_found');
    }

    // 3) CSRF for cookie-authenticated mutations
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method.toUpperCase())) {
      const cookies = req.headers.get('cookie') || '';
      if (cookies.includes('at_session=')) {
        const { parseCookies, getSession } = await import('./lib/security.js');
        const token = parseCookies(req).at_session;
        reqCtx.session = token ? await getSession(db, token) : null;
        if (reqCtx.session) {
          reqCtx.user = {
            id: reqCtx.session.user_id,
            email: reqCtx.session.email,
            name: reqCtx.session.name,
            role: reqCtx.session.role,
            phone: reqCtx.session.phone
          };
          verifyCsrf(reqCtx);
        }
      }
    }

    return await router.handle(reqCtx);
  } catch (e) {
    if (e instanceof ApiError) return fail(e.status, e.message, e.code, e.extra);
    console.error('API ERROR', url.pathname, e?.stack || e);
    return fail(500, 'خطای داخلی سرور.', 'server_error');
  }
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const pathname = url.pathname;

    // CORS preflight (same-origin app, but be explicit)
    if (req.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
          'access-control-allow-headers': 'content-type,x-csrf-token',
          'access-control-allow-credentials': 'true',
          'access-control-max-age': '86400'
        }
      });
    }

    if (pathname === '/api/health' || pathname.startsWith('/api/')) {
      const res = await handleApi(req, env, ctx);
      return withSecurityHeaders(res, req.url);
    }

    // dedicated SEO files (also present as static assets; generated dynamically for accuracy)
    if (pathname === '/robots.txt') {
      const base = env.SHOPSITE_URL || url.origin;
      return withSecurityHeaders(
        new Response(
          `User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /api/\nSitemap: ${base}/sitemap.xml\n`,
          { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=3600' } }
        ),
        req.url
      );
    }
    if (pathname === '/sitemap.xml') {
      const base = env.SHOPSITE_URL || url.origin;
      const cache = createCache(env.AT_KV);
      let slugs = [];
      try {
        const cached = await cache.getJson('cache:v1:sitemap', null);
        if (cached) slugs = cached;
        else {
          const db = createDb(env.DB);
          const rows = await db.all(`SELECT slug FROM products WHERE active = 1`);
          slugs = rows.map((r) => r.slug);
          await cache.setJson('cache:v1:sitemap', slugs, 600);
        }
      } catch {
        slugs = [];
      }
      const urls = [
        `${base}/`,
        `${base}/#store`,
        `${base}/#cart`,
        `${base}/#account`,
        ...slugs.map((s) => `${base}/#product/${encodeURIComponent(s)}`)
      ];
      const xml =
        `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
        urls
          .map(
            (u) =>
              `  <url><loc>${u}</loc><changefreq>daily</changefreq><priority>${u.endsWith('/') ? '1.0' : '0.8'}</priority></url>`
          )
          .join('\n') +
        `\n</urlset>\n`;
      return withSecurityHeaders(
        new Response(xml, {
          headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=600' }
        }),
        req.url
      );
    }

    // page routes handled by the worker (/admin, /)
    if (pathname === '/' || pathname === '/admin' || pathname.startsWith('/admin/')) {
      const page = await servePage(req, env, pathname);
      if (page) return withSecurityHeaders(page, req.url);
    }

    // everything else → static assets
    try {
      const res = await env.ASSETS.fetch(req);
      const headers = new Headers(res.headers);
      if (pathname.startsWith('/assets/')) {
        // Filenames are mutable (app.js, admin.js …), so NEVER mark them
        // immutable: a year-long immutable cache served stale JS against a
        // new backend (404 on removed routes). 5-minute cache + ?v= in HTML.
        headers.set('cache-control', 'public, max-age=300');
      } else if (!headers.get('cache-control')) {
        headers.set('cache-control', 'public, max-age=300');
      }
      return withSecurityHeaders(new Response(res.body, { status: res.status, headers }), req.url);
    } catch (e) {
      console.error('ASSET ERROR', pathname, e?.message || e);
      return withSecurityHeaders(fail(404, 'صفحه یافت نشد.', 'not_found'), req.url);
    }
  },

  async scheduled(_event, env) {
    // keep expired subscriptions accurate even without traffic
    try {
      const db = createDb(env.DB);
      await db.run(
        `UPDATE subscriptions SET status = 'expired', updated_at = ?
          WHERE status = 'active' AND end_at IS NOT NULL AND end_at < ?`,
        [nowIso(), nowIso()]
      );
    } catch (e) {
      console.error('scheduled failed', e?.message || e);
    }
  }
};
