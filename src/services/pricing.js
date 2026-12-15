// Server-side pricing. The browser never decides a price.

import { badRequest, notFound } from '../lib/errors.js';
import { getProductById, getCountries } from '../lib/catalog.js';

export function formatToman(n) {
  return `${Number(n || 0).toLocaleString('en-US')} تومان`;
}

/**
 * pricePlan({ product, volume, durationDays, quantity }) -> { unitPrice, lineTotal }
 * Rules (enforced here, only here):
 *   min_volume <= volume <= max_volume
 *   min_days   <= durationDays <= max_days
 *   unitPrice  = volume * rate_per_gb
 */
export function pricePlan({ product, volume, durationDays, quantity = 1 }) {
  if (!product) throw notFound('محصول یافت نشد.');
  if (product.stock_status === 'out_of_stock') throw badRequest('این سرویس در حال حاضر موجود نیست.', 'out_of_stock');
  if (product.stock_status === 'disabled') throw badRequest('این سرویس غیرفعال است.', 'disabled');
  if (!product.active) throw badRequest('این محصول غیرفعال است.', 'disabled');

  const v = Number(volume);
  const d = Number(durationDays);
  const q = Number(quantity || 1);
  if (!Number.isInteger(v) || v < product.min_volume || v > product.max_volume) {
    throw badRequest(
      `حجم باید بین ${product.min_volume} تا ${product.max_volume} گیگابایت باشد.`,
      'validation',
      { field: 'volume' }
    );
  }
  if (!Number.isInteger(d) || d < product.min_days || d > product.max_days) {
    throw badRequest(
      `مدت اعتبار باید بین ${product.min_days} تا ${product.max_days} روز باشد.`,
      'validation',
      { field: 'duration_days' }
    );
  }
  if (!Number.isInteger(q) || q < 1 || q > 50) {
    throw badRequest('تعداد نامعتبر است.', 'validation', { field: 'quantity' });
  }

  const unitPrice = v * Number(product.rate_per_gb);
  if (unitPrice <= 0) throw badRequest('قیمت محصول تنظیم نشده است.', 'price_missing');
  return { unitPrice, lineTotal: unitPrice * q };
}

/** Validate a plan request body and return product + country + price. */
export async function quotePlan(ctx, { product_id, country_id, volume, duration_days, quantity = 1 }) {
  const product = await getProductById(ctx, product_id);
  if (!product || !product.active) throw notFound('محصول یافت نشد.');
  const countries = await getCountries(ctx);
  const country = countries.find((c) => c.id === Number(country_id));
  if (!country) throw badRequest('کشور سرور انتخاب‌نشده یا غیرفعال است.', 'validation', { field: 'country_id' });
  if (Array.isArray(product.country_ids) && product.country_ids.length > 0 && !product.country_ids.includes(country.id)) {
    throw badRequest('برای این محصول این کشور قابل انتخاب نیست.', 'validation', { field: 'country_id' });
  }
  const price = pricePlan({ product, volume, durationDays: duration_days, quantity });
  return { product, country, ...price };
}

/**
 * Apply a discount code to a subtotal.
 * Returns { discount, code, type, value } — discount is clamped to subtotal.
 */
export async function applyDiscount(ctx, codeInput, subtotal) {
  if (!codeInput) return { discount: 0, code: '', type: null, value: 0 };
  const code = String(codeInput).trim().toUpperCase();
  const row = await ctx.db.get(`SELECT * FROM discount_codes WHERE code = ? COLLATE NOCASE`, [code]);
  if (!row) throw badRequest('کد تخفیف معتبر نیست.', 'invalid_discount');
  if (!row.active) throw badRequest('کد تخفیف غیرفعال است.', 'invalid_discount');
  if (row.expires_at && new Date(row.expires_at).getTime() < Date.now()) {
    throw badRequest('کد تخفیف منقضی شده است.', 'expired_discount');
  }
  if (row.max_uses > 0 && row.used_count >= row.max_uses) {
    throw badRequest('سقف استفاده از این کد تخفیف تکمیل شده است.', 'discount_exhausted');
  }
  if (row.min_amount > 0 && subtotal < row.min_amount) {
    throw badRequest(`حداقل سبد خرید برای این کد ${row.min_amount.toLocaleString('en-US')} تومان است.`, 'discount_min_amount');
  }
  let discount = 0;
  if (row.type === 'percent') discount = Math.floor((subtotal * row.value) / 100);
  else discount = Number(row.value);
  discount = Math.max(0, Math.min(discount, subtotal));
  return { discount, code: row.code, type: row.type, value: row.value };
}
