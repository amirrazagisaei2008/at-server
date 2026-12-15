// Cart + checkout routes (all money maths happens server-side).

import { ok, created, readBody } from '../lib/http.js';
import { badRequest } from '../lib/errors.js';
import * as V from '../lib/validate.js';
import { requireUser } from '../lib/security.js';
import { getCart, addToCart, updateCartItem, removeCartItem, clearCart, quoteCart } from '../services/cart.js';
import { createOrder, checkoutCart, getOrder } from '../services/orders.js';
import { applyDiscount } from '../services/pricing.js';
import { getSettings } from '../lib/settings.js';

export function registerCartRoutes(router) {
  router.get('/api/cart', async (ctx) => {
    await requireUser(ctx);
    const cart = await getCart(ctx);
    return ok({ cart });
  });

  router.post('/api/cart/items', async (ctx) => {
    await requireUser(ctx);
    const body = await readBody(ctx.req);
    const cart = await addToCart(ctx, {
      product_id: body.product_id,
      country_id: body.country_id,
      volume: body.volume,
      duration_days: body.duration_days,
      quantity: body.quantity
    });
    return created({ cart });
  });

  router.patch('/api/cart/items/:id', async (ctx) => {
    await requireUser(ctx);
    const body = await readBody(ctx.req);
    const cart = await updateCartItem(ctx, Number(ctx.params.id), body);
    return ok({ cart });
  });

  router.delete('/api/cart/items/:id', async (ctx) => {
    await requireUser(ctx);
    const cart = await removeCartItem(ctx, Number(ctx.params.id));
    return ok({ cart });
  });

  router.delete('/api/cart', async (ctx) => {
    await requireUser(ctx);
    const cart = await clearCart(ctx);
    return ok({ cart });
  });

  /** Preview cart totals with an optional discount code. */
  router.post('/api/cart/quote', async (ctx) => {
    await requireUser(ctx);
    const body = await readBody(ctx.req).catch(() => ({}));
    const code = String(body.discount_code || '').trim();
    const quote = await quoteCart(ctx, code);
    return ok({ quote });
  });

  /** Validate a discount code alone (checkout UI). */
  router.post('/api/discounts/validate', async (ctx) => {
    await requireUser(ctx);
    const body = await readBody(ctx.req);
    const code = V.code(body.code, { field: 'کد تخفیف' });
    const settings = await getSettings(ctx);
    const subtotal = Number(body.subtotal || 0);
    if (subtotal <= 0) return ok({ valid: true, code, discount: 0, message: 'کد معتبر است.' });
    const d = await applyDiscount(ctx, code, subtotal);
    void settings;
    return ok({ valid: true, code: d.code, discount: d.discount, type: d.type, value: d.value });
  });

  /**
   * Single-product checkout.
   *  - payment_method=wallet → immediate, server-priced, atomic debit
   *  - payment_method=card   → order + pending receipt, admin must approve
   *  - payment_method=gateway→ rejected until a real provider API is configured
   */
  router.post('/api/orders', async (ctx) => {
    await requireUser(ctx);
    const body = await readBody(ctx.req);
    const payment_method = V.enumOf(body.payment_method || 'card', ['wallet', 'card', 'gateway'], {
      field: 'روش پرداخت'
    });
    const items = Array.isArray(body.items) ? body.items.slice(0, 20) : [];
    if (items.length === 0) throw badRequest('سبد خرید خالی است.', 'empty_cart');

    const order = await createOrder(ctx, {
      items,
      payment_method,
      discount_code: String(body.discount_code || '').trim(),
      contact: String(body.contact || '').slice(0, 120),
      customer_note: String(body.customer_note || '').slice(0, 1000),
      delivery: !!body.delivery
    });
    return created({ order });
  });

  /** Checkout the whole cart (wallet only). */
  router.post('/api/cart/checkout', async (ctx) => {
    await requireUser(ctx);
    const body = await readBody(ctx.req).catch(() => ({}));
    const order = await checkoutCart(ctx, {
      discount_code: String(body.discount_code || '').trim(),
      contact: String(body.contact || '').slice(0, 120),
      customer_note: String(body.customer_note || '').slice(0, 1000)
    });
    return created({ order });
  });

  /** Public payment instructions (card number etc.) — read from settings. */
  router.get('/api/payment/methods', async (ctx) => {
    const s = await getSettings(ctx);
    return ok({
      wallet: { enabled: !!s.wallet_enabled },
      card: {
        enabled: !!s.card_payment_enabled,
        card_number: s.card_number,
        card_holder: s.card_holder,
        bank_name: s.bank_name,
        instructions: 'مبلغ را به شماره کارت بالا واریز کنید، سپس رسید (تصویر) و شماره پیگیری را ثبت کنید. سفارش پس از تأیید مدیر فعال می‌شود.'
      },
      gateway: {
        enabled: !!s.gateway_enabled,
        name: s.gateway_name,
        note: s.gateway_docs
      }
    });
  }, { public: true });

  router.get('/api/orders/:id', async (ctx) => {
    await requireUser(ctx);
    const order = await getOrder(ctx, Number(ctx.params.id), ctx.user.id);
    return ok({ order });
  });
}
