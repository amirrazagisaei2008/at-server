// Subscriptions (delivered services): list, renew, expire marking, admin CRUD.

import { badRequest, conflict, notFound, forbidden } from '../lib/errors.js';
import { nowIso, isoPlusDays } from '../lib/http.js';
import { logActivity } from '../lib/activity.js';
import { getProductById } from '../lib/catalog.js';
import { pricePlan } from './pricing.js';

export function decorateSub(s) {
  const now = Date.now();
  const endMs = s.end_at ? new Date(s.end_at).getTime() : 0;
  const startMs = s.start_at ? new Date(s.start_at).getTime() : 0;
  const effectiveStatus =
    s.status === 'active' && endMs && endMs < now ? 'expired' : s.status;
  const days_left = endMs ? Math.max(0, Math.ceil((endMs - now) / 86400_000)) : 0;
  return {
    ...s,
    status: effectiveStatus,
    days_left,
    is_active: effectiveStatus === 'active',
    config_available: !!(s.config_text || s.config_file_data),
    has_file: !!s.config_file_data
  };
}

/** Flip active rows whose end_at passed. Cheap, idempotent. */
export async function markExpired(ctx) {
  try {
    await ctx.db.run(
      `UPDATE subscriptions SET status = 'expired', updated_at = ?
        WHERE status = 'active' AND end_at IS NOT NULL AND end_at < ?`,
      [nowIso(), nowIso()]
    );
  } catch {
    /* ignore */
  }
}

export async function listUserSubscriptions(ctx) {
  await markExpired(ctx);
  const rows = await ctx.db.all(
    `SELECT * FROM subscriptions WHERE user_id = ? ORDER BY id DESC`,
    [ctx.user.id]
  );
  return rows.map(decorateSub);
}

export async function getSubscription(ctx, id) {
  const row = await ctx.db.get(`SELECT * FROM subscriptions WHERE id = ?`, [Number(id)]);
  if (!row) throw notFound('اشتراک یافت نشد.');
  if (row.user_id !== ctx.user.id) throw forbidden('این اشتراک متعلق به شما نیست.');
  return decorateSub(row);
}

/** Renew = create a new order for the same plan; delivery (extend end_at) happens on admin deliver. */
export async function renewSubscription(ctx, id, { quantity = 1 } = {}) {
  const sub = await ctx.db.get(`SELECT * FROM subscriptions WHERE id = ?`, [Number(id)]);
  if (!sub) throw notFound('اشتراک یافت نشد.');
  if (sub.user_id !== ctx.user.id) throw forbidden();
  if (!sub.product_id) throw badRequest('این اشتراک قابل تمدید نیست.', 'not_renewable');

  const product = await getProductById(ctx, sub.product_id);
  if (!product) throw notFound('محصول دیگر موجود نیست.');

  const { unitPrice, lineTotal } = pricePlan({
    product,
    volume: sub.volume_gb,
    durationDays: sub.duration_days,
    quantity
  });

  const { createOrder } = await import('./orders.js');
  const order = await createOrder(ctx, {
    items: [
      {
        product_id: sub.product_id,
        country_id: (await firstCountryForProduct(ctx, sub.product_id)) || 1,
        volume: sub.volume_gb,
        duration_days: sub.duration_days,
        quantity
      }
    ],
    payment_method: 'wallet',
    customer_note: `تمدید اشتراک #${sub.id} (${sub.product_name})`,
    contact: ctx.user.phone || ctx.user.email
  });

  await logActivity(ctx, {
    action: 'subscription.renew',
    entity: 'subscription',
    entityId: String(sub.id),
    detail: `order ${order.order_no} | ${lineTotal} تومان`
  });

  return { order, unit_price: unitPrice, subscription_id: sub.id };
}

async function firstCountryForProduct(ctx, productId) {
  const row = await ctx.db.get(
    `SELECT country_id FROM product_countries WHERE product_id = ? LIMIT 1`,
    [productId]
  );
  if (row) return row.country_id;
  const any = await ctx.db.get(`SELECT id FROM countries WHERE active = 1 ORDER BY id LIMIT 1`);
  return any ? any.id : null;
}

/** Admin: create / update a delivered subscription (manual provisioning). */
export async function adminUpsertSubscription(ctx, body) {
  const id = body.id ? Number(body.id) : null;
  const now = nowIso();
  const status = ['pending', 'active', 'expired', 'cancelled'].includes(body.status) ? body.status : 'active';
  const start = body.start_at || now;
  const days = Math.min(3650, Math.max(1, Number(body.duration_days) || 30));
  const end = body.end_at || isoPlusDays(start, days);

  if (id) {
    const existing = await ctx.db.get(`SELECT * FROM subscriptions WHERE id = ?`, [id]);
    if (!existing) throw notFound('اشتراک یافت نشد.');
    await ctx.db.run(
      `UPDATE subscriptions
          SET product_name = ?, country_name = ?, volume_gb = ?, duration_days = ?, status = ?,
              config_text = ?, config_file_name = ?, config_file_data = ?,
              start_at = ?, end_at = ?, updated_at = ?
        WHERE id = ?`,
      [
        String(body.product_name ?? existing.product_name).slice(0, 200),
        String(body.country_name ?? existing.country_name).slice(0, 200),
        Number(body.volume_gb ?? existing.volume_gb),
        Number(body.duration_days ?? existing.duration_days),
        status,
        String(body.config_text ?? existing.config_text).slice(0, 20000),
        String(body.config_file_name ?? existing.config_file_name).slice(0, 200),
        String(body.config_file_data ?? existing.config_file_data).slice(0, 90000),
        start,
        end,
        now,
        id
      ]
    );
    await logActivity(ctx, { action: 'subscription.update', entity: 'subscription', entityId: String(id), detail: status });
    return decorateSub(await ctx.db.get(`SELECT * FROM subscriptions WHERE id = ?`, [id]));
  }

  if (!body.user_id) throw badRequest('کاربر را انتخاب کنید.', 'validation', { field: 'user_id' });
  const res = await ctx.db.run(
    `INSERT INTO subscriptions
       (user_id, order_id, product_id, product_name, country_name, volume_gb, duration_days,
        status, config_text, config_file_name, config_file_data, start_at, end_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      Number(body.user_id),
      body.order_id ? Number(body.order_id) : null,
      body.product_id ? Number(body.product_id) : null,
      String(body.product_name || '').slice(0, 200),
      String(body.country_name || '').slice(0, 200),
      Number(body.volume_gb || 0),
      days,
      status,
      String(body.config_text || '').slice(0, 20000),
      String(body.config_file_name || '').slice(0, 200),
      String(body.config_file_data || '').slice(0, 90000),
      start,
      end,
      now,
      now
    ]
  );
  const newId = res?.meta?.last_row_id ?? res?.last_row_id;
  await logActivity(ctx, { action: 'subscription.create', entity: 'subscription', entityId: String(newId), detail: `${body.product_name || ''} / user#${body.user_id}` });
  return decorateSub(await ctx.db.get(`SELECT * FROM subscriptions WHERE id = ?`, [newId]));
}

export async function adminListSubscriptions(ctx, { status = '', q = '', limit = 100, offset = 0 } = {}) {
  await markExpired(ctx);
  const where = [];
  const args = [];
  if (status) {
    where.push('s.status = ?');
    args.push(status);
  }
  if (q) {
    where.push('(s.product_name LIKE ? OR s.country_name LIKE ? OR u.email LIKE ? OR s.config_text LIKE ?)');
    args.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
  }
  const rows = await ctx.db.all(
    `SELECT s.*, u.email AS user_email, u.name AS user_name
       FROM subscriptions s JOIN users u ON u.id = s.user_id
       ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY s.id DESC LIMIT ? OFFSET ?`,
    [...args, limit, offset]
  );
  const total = await ctx.db.get(
    `SELECT COUNT(*) AS c FROM subscriptions s JOIN users u ON u.id = s.user_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`,
    args
  );
  return { items: rows.map(decorateSub), total: total?.c || 0 };
}

export async function adminDeleteSubscription(ctx, id) {
  const row = await ctx.db.get(`SELECT * FROM subscriptions WHERE id = ?`, [Number(id)]);
  if (!row) throw notFound('اشتراک یافت نشد.');
  await ctx.db.run(`DELETE FROM subscriptions WHERE id = ?`, [row.id]);
  await logActivity(ctx, { action: 'subscription.delete', entity: 'subscription', entityId: String(row.id), detail: row.product_name });
  return { id: row.id };
}
