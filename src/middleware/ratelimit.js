// Route-aware rate limiting. Strict budgets for auth/upload/payment paths.

import { clientIp } from '../lib/http.js';

const PUBLIC_PREFIXES = ['/api/store', '/api/health', '/api/meta'];

export async function rateLimit(ctx) {
  const { req, rateLimiter } = ctx;
  if (!rateLimiter) return;
  const method = req.method.toUpperCase();
  const path = new URL(req.url).pathname;
  if (method === 'OPTIONS') return;

  const ip = clientIp(req);
  const isPublic = PUBLIC_PREFIXES.some((p) => path.startsWith(p));
  const isMutation = !['GET', 'HEAD'].includes(method);

  // Global per-IP budget (lighter for reads, stricter for writes)
  const globalMax = isPublic ? rateLimiter.defaultMax : Math.min(rateLimiter.defaultMax, rateLimiter.limits.mutation);
  await rateLimiter.enforce(`ip:${ip}`, globalMax);

  // Auth endpoints: very strict, per IP + per target identifier
  if (path === '/api/auth/login' || path === '/api/auth/login-admin') {
    await rateLimiter.enforce(`login:${ip}`, rateLimiter.limits.login);
  } else if (path === '/api/auth/register') {
    await rateLimiter.enforce(`register:${ip}`, rateLimiter.limits.register);
  } else if (path === '/api/auth/recover' || path === '/api/auth/reset') {
    await rateLimiter.enforce(`recover:${ip}`, rateLimiter.limits.recover);
  } else if (path.startsWith('/api/upload')) {
    await rateLimiter.enforce(`upload:${ip}`, rateLimiter.limits.upload);
  } else if (isMutation && path.startsWith('/api/')) {
    await rateLimiter.enforce(`mut:${ip}`, rateLimiter.limits.mutation);
  }
}
