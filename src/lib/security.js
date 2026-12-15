// Cryptography + session helpers.
//
// * Passwords  : PBKDF2-SHA256 (100k iterations — Cloudflare Workers WebCrypto
//               rejects counts above 100000; per-user random salt) — WebCrypto only.
//               Stored hashes carry their own iteration count, so raising the
//               constant later only affects newly written hashes.
// * Sessions   : opaque 32-byte token; DB stores sha256(token). Cookie is HttpOnly+Secure+SameSite.
// * CSRF       : double-submit token issued at login, required on every mutating request.
// * Uploads    : magic-byte validation for images, hard size cap, data-URL encoding.

import { badRequest, forbidden, unauthorized } from './errors.js';

const PBKDF2_ITERATIONS = 100_000; // Cloudflare Workers WebCrypto hard cap
const SESSION_TTL_DAYS = 7;

const enc = new TextEncoder();
const dec = new TextDecoder();

export function sha256Hex(input) {
  return crypto.subtle
    .digest('SHA-256', enc.encode(input))
    .then((buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join(''));
}

export function randomToken(bytes = 32) {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return [...buf].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function b64url(bytes) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(s) {
  const norm = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(norm.padEnd(Math.ceil(norm.length / 4) * 4, '='));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/* ==================== Passwords ==================== */

export async function hashPassword(plain) {
  if (typeof plain !== 'string' || plain.length < 8) {
    throw badRequest('رمز عبور باید حداقل ۸ کاراکتر باشد.', 'validation', { field: 'password' });
  }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', enc.encode(plain), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ITERATIONS },
    key,
    256
  );
  return `pbkdf2$${PBKDF2_ITERATIONS}$${b64url(salt)}$${b64url(new Uint8Array(bits))}`;
}

export async function verifyPassword(plain, stored) {
  if (typeof plain !== 'string' || typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2') return false;
  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < 10_000 || iterations > 1_000_000) return false;
  let salt;
  let expected;
  try {
    salt = b64urlDecode(parts[2]);
    expected = b64urlDecode(parts[3]);
  } catch {
    return false;
  }
  try {
    const key = await crypto.subtle.importKey('raw', enc.encode(plain), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
      key,
      expected.length * 8
    );
    const actual = new Uint8Array(bits);
    if (actual.length !== expected.length) return false;
    // constant-time compare
    let diff = 0;
    for (let i = 0; i < actual.length; i++) diff |= actual[i] ^ expected[i];
    return diff === 0;
  } catch {
    return false;
  }
}

/* ==================== Cookies ==================== */

export function parseCookies(req) {
  const out = {};
  const raw = req.headers.get('cookie');
  if (!raw) return out;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

export function sessionCookie(token, maxAgeSeconds = SESSION_TTL_DAYS * 86400, secure = true) {
  return `at_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure ? '; Secure' : ''}`;
}

export function clearSessionCookie(secure = true) {
  return `at_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`;
}

/** HTTPS in production Workers; plain http only in local dev. */
export function isSecureRequest(req) {
  try {
    return new URL(req.url).protocol === 'https:';
  } catch {
    return false;
  }
}

/* ==================== Sessions (DB-backed) ==================== */

/**
 * Create a session row. Returns { token, csrfToken, expiresAt }.
 * The raw token only ever lives in the HttpOnly cookie.
 */
export async function createSession(db, userId, ip, ua) {
  const token = randomToken(32);
  const id = await sha256Hex(token);
  const csrfToken = randomToken(24);
  const expiresAt = new Date(Date.now() + SESSION_TTL_DAYS * 86400_000).toISOString();
  await db.run(
    `INSERT INTO sessions (id, user_id, csrf_token, ip, user_agent, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [id, userId, csrfToken, ip, (ua || '').slice(0, 300), expiresAt]
  );
  // opportunistic cleanup of expired rows
  await db.run(`DELETE FROM sessions WHERE expires_at < ?`, [nowIso()]).catch(() => {});
  return { token, csrfToken, expiresAt };
}

export async function getSession(db, token) {
  if (!token || typeof token !== 'string' || token.length < 32) return null;
  const id = await sha256Hex(token);
  const row = await db.get(
    `SELECT s.*, u.email, u.name, u.role, u.status AS user_status, u.phone
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id = ? AND s.expires_at > ?`,
    [id, nowIso()]
  );
  if (!row) return null;
  if (row.user_status !== 'active') return null;
  return row;
}

export async function touchSession(db, sessionId) {
  await db.run(`UPDATE sessions SET last_seen_at = ? WHERE id = ?`, [nowIso(), sessionId]).catch(() => {});
}

export async function destroySession(db, token) {
  if (!token) return;
  const id = await sha256Hex(token);
  await db.run(`DELETE FROM sessions WHERE id = ?`, [id]).catch(() => {});
}

function nowIso() {
  return new Date().toISOString();
}

/** Require a valid session; attaches `ctx.user` / `ctx.session`. */
export async function requireUser(ctx) {
  if (ctx.user) return ctx.user;
  const token = parseCookies(ctx.req).at_session;
  const session = token ? await getSession(ctx.db, token) : null;
  if (!session) throw unauthorized();
  ctx.session = session;
  ctx.user = {
    id: session.user_id,
    email: session.email,
    name: session.name,
    role: session.role,
    phone: session.phone
  };
  touchSession(ctx.db, session.id).catch(() => {});
  return ctx.user;
}

export async function requireAdmin(ctx) {
  const user = await requireUser(ctx);
  if (user.role !== 'admin' && user.role !== 'staff') throw forbidden('فقط مدیران به این بخش دسترسی دارند.');
  return user;
}

export async function requireSuperAdmin(ctx) {
  const user = await requireUser(ctx);
  if (user.role !== 'admin') throw forbidden('این عملیات فقط برای مدیر ارشد مجاز است.');
  return user;
}

/** CSRF: mutating requests must carry the session's csrf token in a header. */
export function verifyCsrf(ctx) {
  const method = ctx.req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return;
  if (!ctx.session) throw unauthorized();
  const header =
    ctx.req.headers.get('x-csrf-token') ||
    ctx.req.headers.get('csrf-token') ||
    '';
  if (!header || header !== ctx.session.csrf_token) {
    throw forbidden('توکن امنیتی (CSRF) نامعتبر است. صفحه را تازه‌سازی کنید.', 'csrf');
  }
}

/* ==================== Uploads ==================== */

const MAX_IMAGE_BYTES = 1_500_000; // 1.5 MB after encoding budget

function sniffImage(bytes) {
  if (bytes.length > 3 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'image/png';
  }
  if (bytes.length > 2 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (bytes.length > 11 && dec.decode(bytes.slice(0, 12)).startsWith('RIFF') && dec.decode(bytes.slice(8, 12)) === 'WEBP') {
    return 'image/webp';
  }
  if (bytes.length > 5 && dec.decode(bytes.slice(0, 6)) === 'GIF87a') return 'image/gif';
  if (bytes.length > 5 && dec.decode(bytes.slice(0, 6)) === 'GIF89a') return 'image/gif';
  if (bytes.length > 4 && dec.decode(bytes.slice(0, 4)) === '<svg') return null; // reject SVG (XSS vector)
  return null;
}

/** Accepts a data URL string (base64) from the client, validates magic bytes + size. */
export async function validateImageDataUrl(dataUrl) {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
    throw badRequest('تصویر ارسالی نامعتبر است.', 'validation', { field: 'image' });
  }
  const comma = dataUrl.indexOf(',');
  if (comma < 0) throw badRequest('تصویر ارسالی نامعتبر است.', 'validation', { field: 'image' });
  const meta = dataUrl.slice(0, comma);
  const payload = dataUrl.slice(comma + 1);
  if (!/;base64$/.test(meta)) throw badRequest('فقط تصویر base64 مجاز است.', 'validation', { field: 'image' });
  if (payload.length > Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 64) {
    throw badRequest('حجم تصویر نباید بیشتر از ۱.۵ مگابایت باشد.', 'validation', { field: 'image' });
  }
  let bytes;
  try {
    bytes = b64urlDecode(payload.replace(/\s/g, ''));
  } catch {
    throw badRequest('تصویر ارسالی قابل رمزگشایی نیست.', 'validation', { field: 'image' });
  }
  const mime = sniffImage(bytes);
  if (!mime) throw badRequest('فرمت تصویر مجاز نیست (PNG، JPEG، WebP یا GIF).', 'validation', { field: 'image' });
  if (bytes.length > MAX_IMAGE_BYTES) {
    throw badRequest('حجم تصویر نباید بیشتر از ۱.۵ مگابایت باشد.', 'validation', { field: 'image' });
  }
  return `data:${mime};base64,${payload}`;
}

/** Accepts a text config file (≤ 64 KB) delivered by admin. */
export function validateConfigFile(dataUrl) {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:text/plain')) {
    if (typeof dataUrl === 'string' && dataUrl.startsWith('data:application/octet-stream')) {
      // allow raw config blobs too
    } else {
      throw badRequest('فایل کانفیگ متنی مجاز است.', 'validation', { field: 'file' });
    }
  }
  const comma = dataUrl.indexOf(',');
  if (comma < 0) throw badRequest('فایل ارسالی نامعتبر است.', 'validation', { field: 'file' });
  const payload = dataUrl.slice(comma + 1);
  if (payload.length > 90_000) throw badRequest('حجم فایل نباید بیشتر از ۶۴ کیلوبایت باشد.', 'validation', { field: 'file' });
  return dataUrl;
}
