// Small JSON/HTTP helpers shared by every route.

import { ApiError, badRequest } from './errors.js';

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'same-origin',
  'x-frame-options': 'SAMEORIGIN',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()'
};

export function json(data, init = {}) {
  const { status = 200, headers = {}, ...rest } = init;
  return new Response(JSON.stringify(data ?? null), {
    status,
    headers: { ...JSON_HEADERS, ...headers },
    ...rest
  });
}

export function ok(data, init = {}) {
  return json({ success: true, data }, init);
}

export function created(data, init = {}) {
  return json({ success: true, data }, { ...init, status: 201 });
}

export function fail(status, message, code = 'error', extra = null) {
  return json({ success: false, error: { message, code, ...(extra ? { extra } : {}) } }, { status });
}

export async function readBody(req, maxBytes = 2_500_000) {
  const len = Number(req.headers.get('content-length') || 0);
  if (len > maxBytes) throw badRequest('حجم درخواست بیش از حد مجاز است.', 'payload_too_large');
  let text;
  try {
    text = await req.text();
  } catch {
    throw badRequest('بدنه درخواست قابل خواندن نیست.', 'invalid_body');
  }
  if (text.length > maxBytes) throw badRequest('حجم درخواست بیش از حد مجاز است.', 'payload_too_large');
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw badRequest('ساختار درخواست نامعتبر است.', 'invalid_body');
    }
    return parsed;
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw badRequest('JSON نامعتبر است.', 'invalid_json');
  }
}

export function clientIp(req) {
  return (
    req.headers.get('cf-connecting-ip') ||
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    '0.0.0.0'
  );
}

export function userAgent(req) {
  return (req.headers.get('user-agent') || '').slice(0, 300);
}

/** ISO timestamp helper (UTC, sortable). */
export function nowIso() {
  return new Date().toISOString();
}

/** Add `days` to now and return ISO string. */
export function isoInDays(days) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + Number(days));
  return d.toISOString();
}

/** Add `days` to an existing ISO timestamp. */
export function isoPlusDays(baseIso, days) {
  const d = new Date(baseIso || Date.now());
  d.setUTCDate(d.getUTCDate() + Number(days));
  return d.toISOString();
}

export function randomId(prefix = '', length = 10) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  const buf = new Uint8Array(length);
  crypto.getRandomValues(buf);
  for (let i = 0; i < length; i++) out += alphabet[buf[i] % alphabet.length];
  return prefix + out;
}

/** Order number: AT-261215-4821 (date + random). */
export function orderNo() {
  const d = new Date();
  const y = String(d.getUTCFullYear()).slice(2);
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `AT-${y}${m}${day}-${randomId('', 4)}`;
}
