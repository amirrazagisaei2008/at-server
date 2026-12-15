// Account routes: profile, password change, wallet, orders, subscriptions, invoices.

import { ok, created, readBody, nowIso } from '../lib/http.js';
import { badRequest, notFound, forbidden } from '../lib/errors.js';
import * as V from '../lib/validate.js';
import { hashPassword, verifyPassword, requireUser, validateImageDataUrl } from '../lib/security.js';
import { getBalance, listTransactions, requestTopup } from '../services/wallet.js';
import { listUserOrders, getOrder, cancelOrder } from '../services/orders.js';
import { listUserSubscriptions, getSubscription, renewSubscription, markExpired } from '../services/subscriptions.js';
import { logActivity } from '../lib/activity.js';
import { getSettings } from '../lib/settings.js';

export function registerUserRoutes(router) {
  router.get('/api/user/profile', async (ctx) => {
    const user = await requireUser(ctx);
    const balance = await getBalance(ctx, user.id);
    const row = await ctx.db.get(
      `SELECT id, email, name, phone, role, created_at, last_login_at FROM users WHERE id = ?`,
      [user.id]
    );
    return ok({ ...row, wallet_balance: balance });
  });

  router.patch('/api/user/profile', async (ctx) => {
    const user = await requireUser(ctx);
    const body = await readBody(ctx.req);
    const patch = {};
    if (body.name !== undefined) patch.name = V.safeText(body.name, { field: 'نام', max: 80, required: false });
    if (body.phone !== undefined) patch.phone = V.phone(body.phone);
    if (Object.keys(patch).length === 0) throw badRequest('مقداری برای ویرایش ارسال نشده است.', 'validation');

    const sets = Object.keys(patch).map((k) => `${k} = ?`);
    await ctx.db.run(
      `UPDATE users SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`,
      [...Object.values(patch), nowIso(), user.id]
    );
    await logActivity(ctx, { action: 'user.profile_update', entity: 'user', entityId: String(user.id), detail: Object.keys(patch).join(',') });
    return ok({ updated: true });
  });

  router.post('/api/user/password', async (ctx) => {
    const user = await requireUser(ctx);
    const body = await readBody(ctx.req);
    const current = String(body.current_password || '');
    const next = V.password(body.new_password, { field: 'رمز عبور جدید' });
    const row = await ctx.db.get(`SELECT password_hash FROM users WHERE id = ?`, [user.id]);
    if (!row || !(await verifyPassword(current, row.password_hash))) {
      throw badRequest('رمز عبور فعلی نادرست است.', 'invalid_credentials');
    }
    const hash = await hashPassword(next);
    await ctx.db.run(`UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?`, [hash, nowIso(), user.id]);
    await ctx.db.run(`DELETE FROM sessions WHERE user_id = ? AND id != ?`, [user.id, ctx.session.id]);
    await logActivity(ctx, { action: 'user.password_change', entity: 'user', entityId: String(user.id), detail: '' });
    return ok({ changed: true, message: 'رمز عبور تغییر کرد. سایر نشست‌ها خروج داده شدند.' });
  });

  /* ---------------- wallet ---------------- */
  router.get('/api/user/wallet', async (ctx) => {
    const user = await requireUser(ctx);
    const balance = await getBalance(ctx, user.id);
    const txs = await listTransactions(ctx, user.id, { limit: 100 });
    const settings = await getSettings(ctx);
    return ok({
      balance,
      transactions: txs,
      min_topup: settings.min_topup_toman,
      max_topup: settings.max_topup_toman,
      wallet_enabled: !!settings.wallet_enabled
    });
  });

  router.post('/api/user/wallet/topup', async (ctx) => {
    const user = await requireUser(ctx);
    const body = await readBody(ctx.req);
    const amount = V.int(body.amount, { field: 'مبلغ', min: 1000, max: 100_000_000 });
    const contact = V.str(body.contact || '', { field: 'شماره تماس', max: 120, required: false });
    const req = await requestTopup(ctx, { userId: user.id, amount, contact });
    await logActivity(ctx, { action: 'wallet.topup_request', entity: 'order', entityId: req.order_no, detail: `${amount} تومان` });
    return created(req);
  });

  /* ---------------- orders ---------------- */
  router.get('/api/user/orders', async (ctx) => {
    await requireUser(ctx);
    const orders = await listUserOrders(ctx, { limit: 100 });
    return ok({ orders });
  });

  router.get('/api/user/orders/:id', async (ctx) => {
    const user = await requireUser(ctx);
    const order = await getOrder(ctx, Number(ctx.params.id), user.id);
    return ok({ order });
  });

  router.post('/api/user/orders/:id/cancel', async (ctx) => {
    await requireUser(ctx);
    const order = await cancelOrder(ctx, Number(ctx.params.id));
    return ok({ order });
  });

  /* ---------------- invoice ---------------- */
  router.get('/api/user/orders/:id/invoice', async (ctx) => {
    const user = await requireUser(ctx);
    const order = await getOrder(ctx, Number(ctx.params.id), user.id);
    const settings = await getSettings(ctx);
    const buyer = await ctx.db.get(`SELECT email, name, phone FROM users WHERE id = ?`, [user.id]);
    const number =
      order.invoice_number ||
      `INV-${String(order.order_no).replace(/^AT-/, '')}`;
    return ok({
      invoice: {
        number,
        issued_at: order.paid_at || order.created_at,
        store: {
          name: settings.store_name,
          card_number: settings.card_number,
          card_holder: settings.card_holder,
          bank_name: settings.bank_name,
          contact_email: settings.contact_email,
          contact_phone: settings.contact_phone
        },
        buyer: { name: buyer?.name || user.name, email: buyer?.email || user.email, phone: buyer?.phone || '' },
        order: {
          order_no: order.order_no,
          status: order.status,
          status_label: order.status_label,
          payment_method: order.payment_method,
          payment_status: order.payment_status,
          payment_status_label: order.payment_status_label,
          subtotal: order.subtotal,
          discount_amount: order.discount_amount,
          discount_code: order.discount_code,
          total: order.total,
          created_at: order.created_at,
          paid_at: order.paid_at,
          items: order.items
        }
      }
    });
  });

  /* ---------------- subscriptions ---------------- */
  router.get('/api/user/subscriptions', async (ctx) => {
    await requireUser(ctx);
    await markExpired(ctx);
    const subs = await listUserSubscriptions(ctx);
    return ok({ subscriptions: subs, active_count: subs.filter((s) => s.is_active).length });
  });

  router.get('/api/user/subscriptions/:id', async (ctx) => {
    await requireUser(ctx);
    const sub = await getSubscription(ctx, Number(ctx.params.id));
    return ok({ subscription: sub });
  });

  router.post('/api/user/subscriptions/:id/renew', async (ctx) => {
    await requireUser(ctx);
    const body = await readBody(ctx.req).catch(() => ({}));
    const result = await renewSubscription(ctx, Number(ctx.params.id), { quantity: 1 });
    return created({ ...result, message: 'سفارش تمدید ثبت شد و از کیف پول پرداخت شد. پس از تأیید تیم پشتیبانی، اعتبار تمدید می‌شود.' });
  });

  /* ---------------- submit a payment slip for an order ---------------- */
  router.post('/api/user/orders/:id/receipt', async (ctx) => {
    const user = await requireUser(ctx);
    const body = await readBody(ctx.req, 2_500_000);
    const orderId = Number(ctx.params.id);
    const order = await ctx.db.get(`SELECT * FROM orders WHERE id = ?`, [orderId]);
    if (!order) throw notFound('سفارش یافت نشد.');
    if (order.user_id !== user.id) throw forbidden('این سفارش متعلق به شما نیست.');
    if (!['pending_payment', 'awaiting_review'].includes(order.status)) {
      throw badRequest('برای این سفارش دیگر رسیدی پذیرفته نمی‌شود.', 'order_not_pending');
    }

    const image = body.image ? await validateImageDataUrl(body.image) : '';
    const trackingNo = String(body.tracking_no || '').slice(0, 60);
    const cardLast4 = String(body.card_last4 || '').replace(/\D/g, '').slice(-4);
    if (!image && !trackingNo) {
      throw badRequest('تصویر رسید یا شماره پیگیری را وارد کنید.', 'validation', { field: 'image' });
    }

    const now = nowIso();
    let receipt = await ctx.db.get(
      `SELECT * FROM receipts WHERE order_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1`,
      [orderId]
    );
    if (receipt) {
      await ctx.db.run(
        `UPDATE receipts SET image = COALESCE(NULLIF(?, ''), image), tracking_no = COALESCE(NULLIF(?, ''), tracking_no),
                card_last4 = COALESCE(NULLIF(?, ''), card_last4), updated_at = ? WHERE id = ?`,
        [image, trackingNo, cardLast4, now, receipt.id]
      );
    } else {
      const { randomId } = await import('../lib/http.js');
      const receiptNo = `RC-${randomId('', 6)}`;
      await ctx.db.run(
        `INSERT INTO receipts (receipt_no, order_id, user_id, amount, method, tracking_no, card_last4, image, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'card', ?, ?, ?, 'pending', ?, ?)`,
        [receiptNo, orderId, user.id, order.total, trackingNo, cardLast4, image, now, now]
      );
    }
    await ctx.db.run(
      `UPDATE orders SET status = CASE WHEN status = 'pending_payment' THEN 'awaiting_review' ELSE status END, updated_at = ? WHERE id = ?`,
      [now, orderId]
    );
    await logActivity(ctx, { action: 'receipt.submit', entity: 'order', entityId: order.order_no, detail: trackingNo || 'image' });
    receipt = await ctx.db.get(`SELECT * FROM receipts WHERE order_id = ? ORDER BY id DESC LIMIT 1`, [orderId]);
    return ok({ receipt, message: 'رسید ثبت شد و پس از تأیید مدیر، سفارش فعال می‌شود.' });
  });

  /* ---------------- receipts (customer view) ---------------- */
  router.get('/api/user/receipts', async (ctx) => {
    const user = await requireUser(ctx);
    const rows = await ctx.db.all(
      `SELECT r.*, o.order_no, o.status AS order_status
         FROM receipts r LEFT JOIN orders o ON o.id = r.order_id
        WHERE r.user_id = ? ORDER BY r.id DESC LIMIT 100`,
      [user.id]
    );
    return ok({ receipts: rows });
  });
}
