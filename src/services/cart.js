// Cart (server-side, per user). Prices are re-computed from D1 on every read.

import { badRequest, notFound, unauthorized } from '../lib/errors.js';
import { nowIso } from '../lib/http.js';
import { getProductById, getCountries } from '../lib/catalog.js';
import { pricePlan, applyDiscount } from './pricing.js';

async function ensureCart(ctx, userId) {
  await ctx.db.run(`INSERT OR IGNORE INTO carts (user_id, updated_at) VALUES (?, ?)`, [userId, nowIso()]);
  const row = await ctx.db.get(`SELECT id FROM carts WHERE user_id = ?`, [userId]);
  return row.id;
}

async function getOrCreateUser(ctx) {
  if (!ctx.user) throw unauthorized();
  return ctx.user.id;
}

export async function getCart(ctx) {
  const userId = await getOrCreateUser(ctx);
  const cartId = await ensureCart(ctx, userId);
  const rows = await ctx.db.all(
    `SELECT ci.*, p.slug AS product_slug, p.name_fa AS product_name, p.rate_per_gb,
            p.min_volume, p.max_volume, p.min_days, p.max_days, p.stock_status, p.active,
            c.slug AS country_slug, c.name_fa AS country_name, c.flag AS country_flag
       FROM cart_items ci
       JOIN products p ON p.id = ci.product_id
       JOIN countries c ON c.id = ci.country_id
      WHERE ci.cart_id = ?
      ORDER BY ci.id ASC`,
    [cartId]
  );

  const items = [];
  let subtotal = 0;
  for (const r of rows) {
    let unit = 0;
    try {
      const price = pricePlan({
        product: {
          id: r.product_id,
          active: !!r.active,
          stock_status: r.stock_status,
          min_volume: r.min_volume,
          max_volume: r.max_volume,
          min_days: r.min_days,
          max_days: r.max_days,
          rate_per_gb: r.rate_per_gb
        },
        volume: r.volume_gb,
        durationDays: r.duration_days,
        quantity: r.quantity
      });
      unit = price.unitPrice;
      // keep snapshot fresh (server truth)
      if (unit !== r.unit_price) {
        await ctx.db.run(`UPDATE cart_items SET unit_price = ? WHERE id = ?`, [unit, r.id]);
      }
    } catch (e) {
      // product no longer purchasable — surface the reason
      items.push({
        id: r.id,
        error: e.message,
        product_name: r.product_name,
        country_name: r.country_name
      });
      continue;
    }
    const line = unit * r.quantity;
    subtotal += line;
    items.push({
      id: r.id,
      product_id: r.product_id,
      product_slug: r.product_slug,
      product_name: r.product_name,
      country_id: r.country_id,
      country_slug: r.country_slug,
      country_name: r.country_name,
      country_flag: r.country_flag,
      volume_gb: r.volume_gb,
      duration_days: r.duration_days,
      quantity: r.quantity,
      unit_price: unit,
      line_total: line
    });
  }

  return { id: cartId, items, subtotal, count: items.filter((i) => !i.error).length };
}

export async function addToCart(ctx, body) {
  const userId = await getOrCreateUser(ctx);
  const cartId = await ensureCart(ctx, userId);

  const product = await getProductById(ctx, body.product_id);
  if (!product || !product.active) throw notFound('محصول یافت نشد.');

  const countries = await getCountries(ctx);
  const country = countries.find((c) => c.id === Number(body.country_id));
  if (!country) throw badRequest('کشور سرور را انتخاب کنید.', 'validation', { field: 'country_id' });
  if (Array.isArray(product.country_ids) && product.country_ids.length && !product.country_ids.includes(country.id)) {
    throw badRequest('این کشور برای این محصول انتخاب‌پذیر نیست.', 'validation', { field: 'country_id' });
  }

  const quantity = Math.min(50, Math.max(1, Number(body.quantity) || 1));
  const { unitPrice } = pricePlan({
    product,
    volume: body.volume,
    durationDays: body.duration_days,
    quantity
  });

  // merge identical lines
  const existing = await ctx.db.get(
    `SELECT id, quantity FROM cart_items
      WHERE cart_id = ? AND product_id = ? AND country_id = ? AND volume_gb = ? AND duration_days = ?`,
    [cartId, product.id, country.id, Number(body.volume), Number(body.duration_days)]
  );
  if (existing) {
    const newQty = Math.min(50, existing.quantity + quantity);
    await ctx.db.run(`UPDATE cart_items SET quantity = ?, unit_price = ? WHERE id = ?`, [newQty, unitPrice, existing.id]);
  } else {
    await ctx.db.run(
      `INSERT INTO cart_items (cart_id, product_id, country_id, volume_gb, duration_days, quantity, unit_price)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [cartId, product.id, country.id, Number(body.volume), Number(body.duration_days), quantity, unitPrice]
    );
  }
  await ctx.db.run(`UPDATE carts SET updated_at = ? WHERE id = ?`, [nowIso(), cartId]);
  return getCart(ctx);
}

export async function updateCartItem(ctx, itemId, patch) {
  const userId = await getOrCreateUser(ctx);
  const cartId = await ensureCart(ctx, userId);
  const row = await ctx.db.get(
    `SELECT * FROM cart_items WHERE id = ? AND cart_id = ?`,
    [Number(itemId), cartId]
  );
  if (!row) throw notFound('آیتم سبد خرید یافت نشد.');

  const product = await getProductById(ctx, row.product_id);
  if (!product) throw notFound('محصول دیگر موجود نیست.');

  const volume = patch.volume !== undefined ? Number(patch.volume) : row.volume_gb;
  const days = patch.duration_days !== undefined ? Number(patch.duration_days) : row.duration_days;
  const quantity = patch.quantity !== undefined ? Math.min(50, Math.max(1, Number(patch.quantity))) : row.quantity;

  const { unitPrice } = pricePlan({ product, volume, durationDays: days, quantity });
  await ctx.db.run(
    `UPDATE cart_items SET volume_gb = ?, duration_days = ?, quantity = ?, unit_price = ? WHERE id = ?`,
    [volume, days, quantity, unitPrice, row.id]
  );
  await ctx.db.run(`UPDATE carts SET updated_at = ? WHERE id = ?`, [nowIso(), cartId]);
  return getCart(ctx);
}

export async function removeCartItem(ctx, itemId) {
  const userId = await getOrCreateUser(ctx);
  const cartId = await ensureCart(ctx, userId);
  await ctx.db.run(`DELETE FROM cart_items WHERE id = ? AND cart_id = ?`, [Number(itemId), cartId]);
  await ctx.db.run(`UPDATE carts SET updated_at = ? WHERE id = ?`, [nowIso(), cartId]);
  return getCart(ctx);
}

export async function clearCart(ctx) {
  const userId = await getOrCreateUser(ctx);
  const cartId = await ensureCart(ctx, userId);
  await ctx.db.run(`DELETE FROM cart_items WHERE cart_id = ?`, [cartId]);
  return getCart(ctx);
}

/** Quote the whole cart with an optional discount code (server truth). */
export async function quoteCart(ctx, discountCode = '') {
  const cart = await getCart(ctx);
  if (cart.items.some((i) => i.error)) {
    throw badRequest('برخی آیتم‌های سبد دیگر قابل خرید نیستند.', 'cart_invalid');
  }
  const subtotal = cart.subtotal;
  let discount = 0;
  let appliedCode = '';
  if (discountCode) {
    const d = await applyDiscount(ctx, discountCode, subtotal);
    discount = d.discount;
    appliedCode = d.code;
  }
  return {
    items: cart.items,
    count: cart.count,
    subtotal,
    discount,
    discount_code: appliedCode,
    total: Math.max(0, subtotal - discount)
  };
}
