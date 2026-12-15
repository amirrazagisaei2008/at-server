// Orders: creation (wallet / card-to-card), receipt approval, delivery, renewal.

import { badRequest, conflict, notFound, forbidden } from '../lib/errors.js';
import { nowIso, orderNo, randomId, isoPlusDays } from '../lib/http.js';
import { quotePlan, applyDiscount } from './pricing.js';
import { moveWallet, getBalance } from './wallet.js';
import { logActivity } from '../lib/activity.js';
import { invalidateCatalog } from '../lib/catalog.js';

const ORDER_STATUS_LABELS = {
  pending_payment: 'در انتظار پرداخت',
  awaiting_review: 'در انتظار بررسی رسید',
  paid: 'پرداخت شده — در انتظار تحویل',
  active: 'فعال',
  completed: 'تکمیل‌شده',
  rejected: 'رد شده',
  cancelled: 'لغو شده',
  refunded: 'مسترد شده'
};

const PAYMENT_STATUS_LABELS = {
  unpaid: 'پرداخت‌نشده',
  pending: 'در انتظار تأیید',
  paid: 'پرداخت شده',
  rejected: 'رد شده',
  refunded: 'مسترد شده'
};

export function decorateOrder(o) {
  return {
    ...o,
    status_label: ORDER_STATUS_LABELS[o.status] || o.status,
    payment_status_label: PAYMENT_STATUS_LABELS[o.payment_status] || o.payment_status
  };
}

export async function createOrder(ctx, { items, payment_method, discount_code = '', contact = '', customer_note = '', delivery = false }) {
  const user = ctx.user;
  if (!user) throw forbidden();
  if (!Array.isArray(items) || items.length === 0) throw badRequest('سبد خرید خالی است.', 'empty_cart');
  if (items.length > 20) throw badRequest('تعداد اقلام سفارش بیش از حد مجاز است.', 'validation');

  const { getSettings } = await import('../lib/settings.js');
  const settings = await getSettings(ctx);

  if (payment_method === 'gateway' && !settings.gateway_enabled) {
    throw badRequest(
      'درگاه پرداخت آنلاین هنوز فعال نیست. پس از اتصال API واقعی ارائه‌دهنده در دسترس قرار می‌گیرد.',
      'gateway_disabled'
    );
  }
  if (payment_method === 'wallet' && !settings.wallet_enabled) {
    throw badRequest('پرداخت از کیف پول غیرفعال است.', 'wallet_disabled');
  }
  if (payment_method === 'card' && !settings.card_payment_enabled) {
    throw badRequest('پرداخت کارت به کارت غیرفعال است.', 'card_disabled');
  }
  if (!['wallet', 'card', 'gateway'].includes(payment_method)) {
    throw badRequest('روش پرداخت نامعتبر است.', 'validation', { field: 'payment_method' });
  }

  // ---- price everything on the server ----
  const quoted = [];
  let subtotal = 0;
  for (const raw of items) {
    const q = await quotePlan(ctx, {
      product_id: raw.product_id,
      country_id: raw.country_id,
      volume: raw.volume,
      duration_days: raw.duration_days,
      quantity: raw.quantity || 1
    });
    subtotal += q.lineTotal;
    quoted.push({
      ...q,
      volume: Number(raw.volume),
      duration_days: Number(raw.duration_days),
      quantity: Math.min(50, Math.max(1, Number(raw.quantity) || 1))
    });
  }

  let discount = 0;
  let appliedCode = '';
  if (discount_code) {
    const d = await applyDiscount(ctx, discount_code, subtotal);
    discount = d.discount;
    appliedCode = d.code;
  }
  const total = Math.max(0, subtotal - discount);

  const now = nowIso();
  const no = orderNo();

  // ---- wallet path: debit first, guarded ----
  let walletResult = null;
  if (payment_method === 'wallet') {
    const balance = await getBalance(ctx, user.id);
    if (balance < total) {
      throw conflict(
        `موجودی کیف پول کافی نیست (${balance.toLocaleString('en-US')} از ${total.toLocaleString('en-US')} تومان).`,
        'insufficient_balance'
      );
    }
    walletResult = await moveWallet(ctx, {
      userId: user.id,
      amount: total,
      type: 'purchase',
      direction: 'debit',
      description: `پرداخت سفارش ${no}`,
      reference: no
    });
  }

  try {
    const res = await ctx.db.run(
      `INSERT INTO orders
         (order_no, user_id, contact, customer_note, subtotal, discount_amount, total,
          payment_method, status, payment_status, discount_code, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        no,
        user.id,
        String(contact || '').slice(0, 120),
        String(customer_note || '').slice(0, 1000),
        subtotal,
        discount,
        total,
        payment_method,
        payment_method === 'wallet' ? 'paid' : 'pending_payment',
        payment_method === 'wallet' ? 'paid' : (payment_method === 'gateway' ? 'pending' : 'pending'),
        appliedCode,
        now,
        now
      ]
    );
    const orderId = res?.meta?.last_row_id ?? res?.last_row_id;

    for (const q of quoted) {
      await ctx.db.run(
        `INSERT INTO order_items
           (order_id, product_id, country_id, product_name, country_name, volume_gb, duration_days, quantity, unit_price, line_total)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          orderId,
          q.product.id,
          q.country.id,
          q.product.name_fa,
          q.country.name_fa,
          q.volume,
          q.duration_days,
          q.quantity,
          q.unitPrice,
          q.lineTotal
        ]
      );
    }

    // discount usage
    if (appliedCode && discount > 0) {
      await ctx.db.run(`UPDATE discount_codes SET used_count = used_count + 1 WHERE code = ?`, [appliedCode]);
    }

    // card-to-card → create pending receipt for admin review
    if (payment_method === 'card') {
      const receiptNo = `RC-${randomId('', 6)}`;
      await ctx.db.run(
        `INSERT INTO receipts (receipt_no, order_id, user_id, amount, method, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'card', 'pending', ?, ?)`,
        [receiptNo, orderId, user.id, total, now, now]
      );
    }

    // wallet-paid order is immediately "paid" (delivery still needs admin)
    if (payment_method === 'wallet') {
      await ctx.db.run(`UPDATE orders SET payment_status = 'paid', paid_at = ? WHERE id = ?`, [now, orderId]);
    }

    // Delivery is always an explicit admin action (deliverOrder) — never simulated.
    void delivery;

    await logActivity(ctx, {
      action: 'order.create',
      entity: 'order',
      entityId: no,
      detail: `${payment_method} | ${total} تومان | ${quoted.length} قلم`
    });

    // free the discount / price caches only if needed later
    await ctx.cache.del('cache:v1:stats');

    const order = await getOrder(ctx, orderId, user.id);
    return { ...order, wallet: walletResult ? { balance: walletResult.balance } : null };
  } catch (e) {
    // roll back the wallet debit if order creation failed
    if (walletResult) {
      await moveWallet(ctx, {
        userId: user.id,
        amount: total,
        type: 'refund',
        direction: 'credit',
        description: `بازگشت وجه — ثبت ناموفق سفارش ${no}`,
        reference: no
      }).catch(() => {});
    }
    throw e;
  }
}

export async function getOrder(ctx, orderId, forUserId = null) {
  const row = await ctx.db.get(`SELECT * FROM orders WHERE id = ?`, [Number(orderId)]);
  if (!row) throw notFound('سفارش یافت نشد.');
  if (forUserId !== null && row.user_id !== forUserId) throw forbidden('این سفارش متعلق به شما نیست.');
  const items = await ctx.db.all(`SELECT * FROM order_items WHERE order_id = ?`, [row.id]);
  const receipts = await ctx.db.all(
    `SELECT id, receipt_no, amount, status, tracking_no, card_last4, admin_note, created_at, reviewed_at
       FROM receipts WHERE order_id = ? ORDER BY id DESC`,
    [row.id]
  );
  return decorateOrder({ ...row, items, receipts });
}

export async function listUserOrders(ctx, { limit = 50, offset = 0 } = {}) {
  const rows = await ctx.db.all(
    `SELECT * FROM orders WHERE user_id = ? ORDER BY id DESC LIMIT ? OFFSET ?`,
    [ctx.user.id, limit, offset]
  );
  return rows.map(decorateOrder);
}

export async function listAllOrders(ctx, { status = '', q = '', limit = 100, offset = 0 } = {}) {
  const where = [];
  const args = [];
  if (status) {
    where.push('o.status = ?');
    args.push(status);
  }
  if (q) {
    where.push('(o.order_no LIKE ? OR u.email LIKE ? OR u.name LIKE ?)');
    args.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }
  const sql = `
    SELECT o.*, u.email AS user_email, u.name AS user_name
      FROM orders o JOIN users u ON u.id = o.user_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ORDER BY o.id DESC LIMIT ? OFFSET ?`;
  const rows = await ctx.db.all(sql, [...args, limit, offset]);
  const total = await ctx.db.get(
    `SELECT COUNT(*) AS c FROM orders o JOIN users u ON u.id = o.user_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`,
    args
  );
  return { items: rows.map(decorateOrder), total: total?.c || 0 };
}

/**
 * Approve a card-to-card receipt → order becomes paid (money recorded in wallet ledger
 * only if the receipt was a top-up; product orders just flip to paid awaiting delivery).
 */
export async function approveReceipt(ctx, receiptId, { note = '' } = {}) {
  const r = await ctx.db.get(`SELECT * FROM receipts WHERE id = ?`, [Number(receiptId)]);
  if (!r) throw notFound('رسید یافت نشد.');
  if (r.status !== 'pending') throw conflict('این رسید قبلاً بررسی شده است.', 'already_reviewed');

  const now = nowIso();
  await ctx.db.run(
    `UPDATE receipts SET status = 'approved', admin_note = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ? WHERE id = ? AND status = 'pending'`,
    [String(note || '').slice(0, 500), ctx.user.id, now, now, r.id]
  );

  if (r.order_id) {
    const order = await ctx.db.get(`SELECT * FROM orders WHERE id = ?`, [r.order_id]);
    if (order && (order.status === 'pending_payment' || order.status === 'awaiting_review')) {
      const isTopup = order.customer_note === 'شارژ کیف پول';
      if (isTopup) {
        // Wallet top-up: credit the wallet exactly once (receipt was pending → approved).
        await moveWallet(ctx, {
          userId: order.user_id,
          amount: order.total,
          type: 'topup',
          direction: 'credit',
          description: `شارژ کیف پول — تأیید رسید ${r.receipt_no}`,
          orderId: order.id,
          receiptId: r.id,
          reference: r.tracking_no || r.receipt_no,
          createdBy: ctx.user.id
        });
      }
      await ctx.db.run(
        `UPDATE orders SET status = 'paid', payment_status = 'paid', paid_at = ?, updated_at = ? WHERE id = ?`,
        [now, now, order.id]
      );
    }
  }

  await logActivity(ctx, { action: 'receipt.approve', entity: 'receipt', entityId: r.receipt_no, detail: `${r.amount} تومان${note ? ' | ' + note : ''}` });
  await ctx.cache.del('cache:v1:stats');
  return ctx.db.get(`SELECT * FROM receipts WHERE id = ?`, [r.id]);
}

export async function rejectReceipt(ctx, receiptId, { reason = '' } = {}) {
  const r = await ctx.db.get(`SELECT * FROM receipts WHERE id = ?`, [Number(receiptId)]);
  if (!r) throw notFound('رسید یافت نشد.');
  if (r.status !== 'pending') throw conflict('این رسید قبلاً بررسی شده است.', 'already_reviewed');
  const why = String(reason || '').trim().slice(0, 500);
  if (!why) throw badRequest('دلیل رد رسید الزامی است.', 'validation', { field: 'reason' });

  const now = nowIso();
  await ctx.db.run(
    `UPDATE receipts SET status = 'rejected', admin_note = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ? WHERE id = ? AND status = 'pending'`,
    [why, ctx.user.id, now, now, r.id]
  );
  if (r.order_id) {
    await ctx.db.run(
      `UPDATE orders SET status = 'rejected', payment_status = 'rejected', reject_reason = ?, updated_at = ? WHERE id = ?`,
      [why, now, r.order_id]
    );
  }
  await logActivity(ctx, { action: 'receipt.reject', entity: 'receipt', entityId: r.receipt_no, detail: why });
  await ctx.cache.del('cache:v1:stats');
  return ctx.db.get(`SELECT * FROM receipts WHERE id = ?`, [r.id]);
}

/** Attach a tracking number to a receipt (admin). */
export async function updateReceipt(ctx, receiptId, patch) {
  const r = await ctx.db.get(`SELECT * FROM receipts WHERE id = ?`, [Number(receiptId)]);
  if (!r) throw notFound('رسید یافت نشد.');
  await ctx.db.run(
    `UPDATE receipts SET tracking_no = ?, card_last4 = ?, admin_note = ?, updated_at = ? WHERE id = ?`,
    [
      String(patch.tracking_no ?? r.tracking_no).slice(0, 60),
      String(patch.card_last4 ?? r.card_last4).slice(0, 10),
      String(patch.admin_note ?? r.admin_note).slice(0, 500),
      nowIso(),
      r.id
    ]
  );
  return ctx.db.get(`SELECT * FROM receipts WHERE id = ?`, [r.id]);
}

/**
 * Deliver a paid order: creates/extends subscriptions, stores config + optional file,
 * sets order active. This is the only path that produces an "active" service.
 */
export async function deliverOrder(ctx, orderId, payload = {}) {
  const order = await ctx.db.get(`SELECT * FROM orders WHERE id = ?`, [Number(orderId)]);
  if (!order) throw notFound('سفارش یافت نشد.');
  if (!['paid', 'awaiting_review', 'active', 'completed'].includes(order.status)) {
    throw conflict('فقط سفارش‌های پرداخت‌شده قابل تحویل هستند.', 'not_paid');
  }

  const items = await ctx.db.all(`SELECT * FROM order_items WHERE order_id = ?`, [order.id]);
  if (items.length === 0) throw badRequest('این سفارش قلم کالایی ندارد.', 'no_items');

  const now = nowIso();
  const isTopupOnly = items.length === 1 && items[0].product_id === null;
  if (isTopupOnly) {
    throw badRequest('این سفارش شارژ کیف پول است و نیاز به تحویل ندارد.', 'topup_order');
  }

  for (const item of items) {
    const existing = await ctx.db.get(
      `SELECT * FROM subscriptions WHERE order_id = ? AND product_id IS ? AND volume_gb = ? AND duration_days = ?`,
      [order.id, item.product_id, item.volume_gb, item.duration_days]
    );
    const start = existing?.end_at && new Date(existing.end_at) > new Date() ? existing.end_at : now;
    const end = isoPlusDays(start, item.duration_days);

    if (existing) {
      await ctx.db.run(
        `UPDATE subscriptions
            SET status = 'active', config_text = ?, config_file_name = ?, config_file_data = ?,
                start_at = ?, end_at = ?, updated_at = ?
          WHERE id = ?`,
        [
          String(payload.config_text ?? existing.config_text).slice(0, 20000),
          String(payload.config_file_name ?? existing.config_file_name).slice(0, 200),
          String(payload.config_file_data ?? existing.config_file_data).slice(0, 90000),
          start,
          end,
          now,
          existing.id
        ]
      );
    } else {
      await ctx.db.run(
        `INSERT INTO subscriptions
           (user_id, order_id, product_id, product_name, country_name, volume_gb, duration_days,
            status, config_text, config_file_name, config_file_data, start_at, end_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?)`,
        [
          order.user_id,
          order.id,
          item.product_id,
          item.product_name,
          item.country_name,
          item.volume_gb,
          item.duration_days,
          String(payload.config_text || '').slice(0, 20000),
          String(payload.config_file_name || '').slice(0, 200),
          String(payload.config_file_data || '').slice(0, 90000),
          now,
          end,
          now,
          now
        ]
      );
    }
  }

  await ctx.db.run(
    `UPDATE orders SET status = 'active', payment_status = 'paid', delivered_at = COALESCE(delivered_at, ?), updated_at = ? WHERE id = ?`,
    [now, now, order.id]
  );

  await logActivity(ctx, { action: 'order.deliver', entity: 'order', entityId: order.order_no, detail: `${items.length} قلم تحویل داده شد` });
  await ctx.cache.del('cache:v1:stats');
  return getOrder(ctx, order.id);
}

/** Admin can change any order status (with validation of allowed transitions). */
export async function setOrderStatus(ctx, orderId, status, { reason = '' } = {}) {
  const allowed = ['pending_payment', 'awaiting_review', 'paid', 'active', 'completed', 'rejected', 'cancelled', 'refunded'];
  if (!allowed.includes(status)) throw badRequest('وضعیت نامعتبر است.', 'validation', { field: 'status' });
  const order = await ctx.db.get(`SELECT * FROM orders WHERE id = ?`, [Number(orderId)]);
  if (!order) throw notFound('سفارش یافت نشد.');

  const now = nowIso();
  const patch = { status, updated_at: now };
  if (status === 'rejected' || status === 'cancelled') {
    patch.reject_reason = String(reason || patch.reject_reason || '').slice(0, 500);
    if (status === 'rejected') patch.payment_status = order.payment_status === 'paid' ? 'rejected' : order.payment_status;
  }
  if (status === 'paid' || status === 'active' || status === 'completed') {
    patch.payment_status = 'paid';
    if (!order.paid_at) patch.paid_at = now;
  }
  if (status === 'refunded') {
    patch.payment_status = 'refunded';
    // refund the money to the wallet if it was wallet-paid
    if (order.payment_method === 'wallet' && order.payment_status === 'paid') {
      await moveWallet(ctx, {
        userId: order.user_id,
        amount: order.total,
        type: 'refund',
        direction: 'credit',
        description: `بازگشت وجه سفارش ${order.order_no}`,
        orderId: order.id,
        createdBy: ctx.user.id
      });
      patch.payment_status = 'refunded';
    }
  }

  const keys = Object.keys(patch);
  await ctx.db.run(
    `UPDATE orders SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`,
    [...keys.map((k) => patch[k]), order.id]
  );

  await logActivity(ctx, { action: 'order.status', entity: 'order', entityId: order.order_no, detail: `${order.status} → ${status}${reason ? ' | ' + reason : ''}` });
  await ctx.cache.del('cache:v1:stats');
  return getOrder(ctx, order.id);
}

/** Customer-side cancel of an unpaid order. */
export async function cancelOrder(ctx, orderId) {
  const order = await ctx.db.get(`SELECT * FROM orders WHERE id = ?`, [Number(orderId)]);
  if (!order) throw notFound('سفارش یافت نشد.');
  if (order.user_id !== ctx.user.id) throw forbidden();
  if (!['pending_payment', 'awaiting_review'].includes(order.status)) {
    throw conflict('فقط سفارش‌های پرداخت‌نشده قابل لغو هستند.', 'not_cancellable');
  }
  const now = nowIso();
  await ctx.db.run(
    `UPDATE orders SET status = 'cancelled', updated_at = ? WHERE id = ? AND status IN ('pending_payment','awaiting_review')`,
    [now, order.id]
  );
  await ctx.db.run(`UPDATE receipts SET status = 'rejected', admin_note = 'سفارش لغو شد', updated_at = ? WHERE order_id = ? AND status = 'pending'`, [now, order.id]);
  await logActivity(ctx, { action: 'order.cancel', entity: 'order', entityId: order.order_no, detail: 'لغو توسط مشتری' });
  return getOrder(ctx, order.id);
}

/** Wallet checkout of the server-quoted cart. */
export async function checkoutCart(ctx, { discount_code = '', contact = '', customer_note = '' } = {}) {
  const { getCart } = await import('./cart.js');
  const cart = await getCart(ctx);
  if (cart.items.length === 0) throw badRequest('سبد خرید خالی است.', 'empty_cart');
  if (cart.items.some((i) => i.error)) throw badRequest('برخی اقلام سبد دیگر معتبر نیستند.', 'cart_invalid');

  const order = await createOrder(ctx, {
    items: cart.items.map((i) => ({
      product_id: i.product_id,
      country_id: i.country_id,
      volume: i.volume_gb,
      duration_days: i.duration_days,
      quantity: i.quantity
    })),
    payment_method: 'wallet',
    discount_code,
    contact,
    customer_note
  });

  const { clearCart } = await import('./cart.js');
  await clearCart(ctx);
  await invalidateCatalog(ctx).catch(() => {});
  return order;
}
