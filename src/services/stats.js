// Dashboard / sales reports (admin). All numbers are computed from D1.

import { KEYS } from '../lib/cache.js';

export async function salesStats(ctx, days = 30) {
  const cached = await ctx.cache.getJson(`${KEYS.stats}:${days}`, null);
  if (cached) return cached;

  const since = new Date(Date.now() - days * 86400_000).toISOString();

  const paid = await ctx.db.get(
    `SELECT COUNT(*) AS orders, COALESCE(SUM(total),0) AS revenue
       FROM orders WHERE payment_status = 'paid' AND paid_at >= ?`,
    [since]
  );
  const byStatus = await ctx.db.all(
    `SELECT status, COUNT(*) AS count, COALESCE(SUM(total),0) AS amount
       FROM orders WHERE created_at >= ? GROUP BY status`,
    [since]
  );
  const byProduct = await ctx.db.all(
    `SELECT oi.product_name, COUNT(*) AS count, COALESCE(SUM(oi.line_total),0) AS amount
       FROM order_items oi JOIN orders o ON o.id = oi.order_id
      WHERE o.payment_status = 'paid' AND o.paid_at >= ?
      GROUP BY oi.product_name ORDER BY amount DESC`,
    [since]
  );
  const pendingReceipts = await ctx.db.get(
    `SELECT COUNT(*) AS count, COALESCE(SUM(amount),0) AS amount FROM receipts WHERE status = 'pending'`
  );
  const users = await ctx.db.get(`SELECT COUNT(*) AS count FROM users`);
  const activeSubs = await ctx.db.get(
    `SELECT COUNT(*) AS count FROM subscriptions WHERE status = 'active' AND (end_at IS NULL OR end_at > ?)`,
    [new Date().toISOString()]
  );
  const walletLiability = await ctx.db.get(`SELECT COALESCE(SUM(balance),0) AS total FROM wallets`);
  const daily = await ctx.db.all(
    `SELECT substr(paid_at, 1, 10) AS day, COUNT(*) AS orders, COALESCE(SUM(total),0) AS revenue
       FROM orders WHERE payment_status = 'paid' AND paid_at >= ?
      GROUP BY day ORDER BY day ASC`,
    [since]
  );
  const topCodes = await ctx.db.all(
    `SELECT discount_code, COUNT(*) AS uses, COALESCE(SUM(discount_amount),0) AS saved
       FROM orders WHERE discount_code != '' AND created_at >= ?
      GROUP BY discount_code ORDER BY uses DESC LIMIT 10`,
    [since]
  );

  const stats = {
    range_days: days,
    revenue: Number(paid?.revenue || 0),
    paid_orders: Number(paid?.orders || 0),
    by_status: byStatus,
    by_product: byProduct,
    pending_receipts: {
      count: Number(pendingReceipts?.count || 0),
      amount: Number(pendingReceipts?.amount || 0)
    },
    users: Number(users?.count || 0),
    active_subscriptions: Number(activeSubs?.count || 0),
    wallet_total_balance: Number(walletLiability?.total || 0),
    daily,
    top_discount_codes: topCodes,
    // Explicitly null — we never invent uptime/ping/delivery numbers.
    live_metrics: null,
    generated_at: new Date().toISOString()
  };

  await ctx.cache.setJson(`${KEYS.stats}:${days}`, stats, 60);
  return stats;
}

export function invalidateStats(ctx) {
  return ctx.cache.delPrefix('cache:v1:stats');
}
