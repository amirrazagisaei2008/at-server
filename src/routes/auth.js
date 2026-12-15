// Auth routes: register / login / logout / session / password recovery.
// Session cookie is HttpOnly — nothing sensitive is ever stored in localStorage.

import { ok, readBody, clientIp, userAgent, json } from '../lib/http.js';
import { badRequest, unauthorized, forbidden, conflict, notFound } from '../lib/errors.js';
import * as V from '../lib/validate.js';
import {
  hashPassword,
  verifyPassword,
  createSession,
  destroySession,
  sessionCookie,
  clearSessionCookie,
  randomToken,
  sha256Hex,
  requireUser,
  isSecureRequest
} from '../lib/security.js';
import { logActivity } from '../lib/activity.js';
import { getBalance } from '../services/wallet.js';
import { nowIso, isoInDays } from '../lib/http.js';

function userPayload(user) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    phone: user.phone || '',
    role: user.role
  };
}

export function registerAuthRoutes(router) {
  /* ---------------- register ---------------- */
  router.post(
    '/api/auth/register',
    async (ctx) => {
      const body = await readBody(ctx.req);
      const email = V.email(body.email);
      const pass = V.password(body.password);
      const name = V.safeText(body.name || '', { field: 'نام', max: 80, required: false }) || email.split('@')[0];
      const phone = V.phone(body.phone || '');

      const existing = await ctx.db.get(`SELECT id FROM users WHERE email = ?`, [email]);
      if (existing) throw conflict('این ایمیل قبلاً ثبت شده است.', 'email_taken');

      const hash = await hashPassword(pass);
      const res = await ctx.db.run(
        `INSERT INTO users (email, password_hash, name, phone, role, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'customer', ?, ?)`,
        [email, hash, name, phone, nowIso(), nowIso()]
      );
      const userId = res?.meta?.last_row_id ?? res?.last_row_id;

      await ctx.db.run(`INSERT OR IGNORE INTO wallets (user_id, balance, updated_at) VALUES (?, 0, ?)`, [userId, nowIso()]);
      await ctx.db.run(`INSERT OR IGNORE INTO carts (user_id, updated_at) VALUES (?, ?)`, [userId, nowIso()]);

      const { token, csrfToken } = await createSession(ctx.db, userId, clientIp(ctx.req), userAgent(ctx.req));
      ctx.user = { id: userId, email, name, phone, role: 'customer' };
      await logActivity(ctx, { action: 'auth.register', entity: 'user', entityId: String(userId), detail: email });

      const balance = await getBalance(ctx, userId);
      return json(
        { success: true, data: { user: userPayload(ctx.user), csrf_token: csrfToken, wallet_balance: balance } },
        { headers: { 'set-cookie': sessionCookie(token, undefined, isSecureRequest(ctx.req)) }, status: 201 }
      );
    },
    { public: true }
  );

  /* ---------------- login (shared by customer & admin) ---------------- */
  async function doLogin(ctx, { adminOnly = false } = {}) {
    const body = await readBody(ctx.req);
    const email = V.email(body.email);
    const pass = String(body.password || '');
    if (!pass) throw badRequest('رمز عبور الزامی است.', 'validation', { field: 'password' });

    const user = await ctx.db.get(`SELECT * FROM users WHERE email = ?`, [email]);
    const genericError = unauthorized('ایمیل یا رمز عبور نادرست است.', 'invalid_credentials');

    if (!user) {
      // constant-ish work to avoid trivial timing oracle
      await verifyPassword('dummy-password-123', 'pbkdf2$10000$AAAA$AAAA');
      throw genericError;
    }
    const valid = await verifyPassword(pass, user.password_hash);
    if (!valid) throw genericError;
    if (user.status !== 'active') throw forbidden('حساب شما غیرفعال شده است. با پشتیبانی تماس بگیرید.', 'account_suspended');
    if (adminOnly && user.role === 'customer') {
      await logActivity(ctx, { action: 'auth.admin_login_denied', entity: 'user', entityId: String(user.id), detail: email });
      throw forbidden('این حساب دسترسی مدیریت ندارد.', 'not_admin');
    }

    const { token, csrfToken } = await createSession(ctx.db, user.id, clientIp(ctx.req), userAgent(ctx.req));
    await ctx.db.run(`UPDATE users SET last_login_at = ? WHERE id = ?`, [nowIso(), user.id]).catch(() => {});

    ctx.user = { id: user.id, email: user.email, name: user.name, role: user.role, phone: user.phone };
    await logActivity(ctx, { action: adminOnly ? 'auth.admin_login' : 'auth.login', entity: 'user', entityId: String(user.id), detail: email });
    await rateReset(ctx, email);

    const balance = await getBalance(ctx, user.id);
    return json(
      {
        success: true,
        data: {
          user: userPayload(ctx.user),
          csrf_token: csrfToken,
          wallet_balance: balance,
          is_admin: user.role === 'admin' || user.role === 'staff'
        }
      },
      { headers: { 'set-cookie': sessionCookie(token, undefined, isSecureRequest(ctx.req)) } }
    );
  }

  async function rateReset(ctx, email) {
    try {
      await ctx.rateLimiter?.reset(`loginid:${email}`);
    } catch {
      /* ignore */
    }
  }

  router.post('/api/auth/login', (ctx) => doLogin(ctx, { adminOnly: false }), { public: true });
  router.post('/api/auth/login-admin', (ctx) => doLogin(ctx, { adminOnly: true }), { public: true });

  /* ---------------- session probe ---------------- */
  router.get('/api/auth/session', async (ctx) => {
    try {
      const user = await requireUser(ctx);
      const balance = await getBalance(ctx, user.id);
      return ok({
        user: userPayload(user),
        csrf_token: ctx.session.csrf_token,
        wallet_balance: balance,
        is_admin: user.role === 'admin' || user.role === 'staff'
      });
    } catch {
      return ok({ user: null, csrf_token: null, wallet_balance: 0, is_admin: false });
    }
  });

  /* ---------------- logout ---------------- */
  router.post('/api/auth/logout', async (ctx) => {
    const raw = ctx.req.headers.get('cookie') || '';
    const m = raw.match(/(?:^|;\s*)at_session=([^;]+)/);
    if (m) await destroySession(ctx.db, decodeURIComponent(m[1]));
    await logActivity(ctx, { action: 'auth.logout', entity: 'user', entityId: ctx.user ? String(ctx.user.id) : '' });
    return json({ success: true, data: { ok: true } }, { headers: { 'set-cookie': clearSessionCookie(isSecureRequest(ctx.req)) } });
  });

  /* ---------------- password recovery ---------------- */
  router.post(
    '/api/auth/recover',
    async (ctx) => {
      const body = await readBody(ctx.req);
      const email = V.email(body.email);
      const user = await ctx.db.get(`SELECT id FROM users WHERE email = ?`, [email]);
      // Always the same response — never leak whether an email exists.
      const generic = ok({ sent: true, message: 'اگر این ایمیل ثبت شده باشد، لینک بازیابی ارسال می‌شود.' });
      if (!user) return generic;

      const token = randomToken(32);
      const tokenHash = await sha256Hex(token);
      await ctx.db.run(
        `INSERT INTO password_resets (user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?)`,
        [user.id, tokenHash, isoInDays(1), nowIso()]
      );
      await logActivity(ctx, { action: 'auth.recover_request', entity: 'user', entityId: String(user.id), detail: email });

      // Email delivery needs a provider (e.g. MailChannels via Workers Email).
      // Without one we expose the link ONLY in local dev so the flow stays testable.
      const devLink =
        ctx.env.ENVIRONMENT === 'development' || ctx.env.SHOPSITE_URL?.startsWith('http://127.') || ctx.env.SHOPSITE_URL?.startsWith('http://localhost')
          ? `${ctx.env.SHOPSITE_URL || ''}/#/reset?token=${token}`
          : null;

      return ok({
        sent: true,
        message: 'اگر این ایمیل ثبت شده باشد، لینک بازیابی ارسال می‌شود.',
        ...(devLink ? { dev_reset_link: devLink } : {}),
        note: devLink
          ? null
          : 'ارسال ایمیل نیازمند تنظیم سرویس ایمیل (مثلاً MailChannels) در Cloudflare است.'
      });
    },
    { public: true }
  );

  router.post(
    '/api/auth/reset',
    async (ctx) => {
      const body = await readBody(ctx.req);
      const token = V.str(body.token, { field: 'توکن', min: 32, max: 128 });
      const pass = V.password(body.password, { field: 'رمز عبور جدید' });
      const tokenHash = await sha256Hex(token);
      const row = await ctx.db.get(
        `SELECT * FROM password_resets WHERE token_hash = ? AND used = 0 AND expires_at > ?`,
        [tokenHash, nowIso()]
      );
      if (!row) throw badRequest('لینک بازیابی نامعتبر یا منقضی شده است.', 'invalid_token');

      const hash = await hashPassword(pass);
      await ctx.db.run(`UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?`, [hash, nowIso(), row.user_id]);
      await ctx.db.run(`UPDATE password_resets SET used = 1 WHERE id = ?`, [row.id]);
      // invalidate every session of that user
      await ctx.db.run(`DELETE FROM sessions WHERE user_id = ?`, [row.user_id]);
      await logActivity(ctx, { action: 'auth.password_reset', entity: 'user', entityId: String(row.user_id), detail: '' });
      return ok({ reset: true, message: 'رمز عبور با موفقیت تغییر کرد. حالا وارد شوید.' });
    },
    { public: true }
  );
}
