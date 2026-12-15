// Admin API — every route requires an authenticated admin/staff session.
// Knowing "/admin" gives nothing without a logged-in privileged account.

import { ok, created, readBody, nowIso, clientIp } from '../lib/http.js';
import { badRequest, notFound, conflict, forbidden } from '../lib/errors.js';
import * as V from '../lib/validate.js';
import { requireAdmin, requireSuperAdmin, hashPassword, validateImageDataUrl, validateConfigFile } from '../lib/security.js';
import { getSettings, setSettings } from '../lib/settings.js';
import { invalidateCatalog, getProducts, getCategories, getCountries } from '../lib/catalog.js';
import { salesStats, invalidateStats } from '../services/stats.js';
import { logActivity, listActivity } from '../lib/activity.js';
import { moveWallet, getBalance } from '../services/wallet.js';
import {
  listAllOrders,
  getOrder,
  approveReceipt,
  rejectReceipt,
  updateReceipt,
  deliverOrder,
  setOrderStatus
} from '../services/orders.js';
import {
  adminListSubscriptions,
  adminUpsertSubscription,
  adminDeleteSubscription
} from '../services/subscriptions.js';

async function audit(ctx, action, entity, entityId, detail = '') {
  await logActivity(ctx, { action, entity, entityId: String(entityId ?? ''), detail });
}

export function registerAdminRoutes(router) {
  /* ============ guard ============ */
  const guard = async (ctx) => {
    const user = await requireAdmin(ctx);
    ctx.user = user;
    return user;
  };

  /* ================= 1. Dashboard ================= */
  router.get('/api/admin/stats', async (ctx) => {
    await guard(ctx);
    const days = Math.min(365, Math.max(1, Number(ctx.url.searchParams.get('days') || 30)));
    const stats = await salesStats(ctx, days);
    return ok({ stats });
  });

  router.get('/api/admin/activity', async (ctx) => {
    await guard(ctx);
    const limit = Math.min(500, Number(ctx.url.searchParams.get('limit') || 100));
    const offset = Number(ctx.url.searchParams.get('offset') || 0);
    const action = ctx.url.searchParams.get('action') || '';
    const items = await listActivity(ctx, { limit, offset, action });
    return ok({ items });
  });

  /* ================= 2-5. Products ================= */
  router.get('/api/admin/products', async (ctx) => {
    await guard(ctx);
    const products = await getProducts(ctx, { fresh: true, includeInactive: true });
    return ok({ products });
  });

  async function readProductBody(ctx, partial = false) {
    const body = await readBody(ctx.req, 3_000_000);
    const out = {};
    if (!partial || body.name_fa !== undefined) out.name_fa = V.str(body.name_fa, { field: 'نام فارسی', min: 1, max: 120 });
    if (!partial || body.slug !== undefined) out.slug = V.slug(body.slug, { field: 'اسلاگ' });
    if (body.name_en !== undefined) out.name_en = V.str(body.name_en, { field: 'نام انگلیسی', max: 120, required: false });
    if (body.description !== undefined) out.description = V.safeText(body.description, { field: 'توضیحات', max: 4000, required: false });
    if (body.category_id !== undefined) out.category_id = body.category_id ? V.int(body.category_id, { field: 'دسته‌بندی', min: 1 }) : null;
    if (body.rate_per_gb !== undefined) out.rate_per_gb = V.int(body.rate_per_gb, { field: 'قیمت هر گیگابایت', min: 0, max: 100_000_000 });
    if (body.min_volume !== undefined) out.min_volume = V.int(body.min_volume, { field: 'حداقل حجم', min: 1, max: 100_000 });
    if (body.max_volume !== undefined) out.max_volume = V.int(body.max_volume, { field: 'حداکثر حجم', min: 1, max: 100_000 });
    if (body.min_days !== undefined) out.min_days = V.int(body.min_days, { field: 'حداقل روز', min: 1, max: 3650 });
    if (body.max_days !== undefined) out.max_days = V.int(body.max_days, { field: 'حداکثر روز', min: 1, max: 3650 });
    if (body.duration_days !== undefined) out.duration_days = V.int(body.duration_days, { field: 'مدت اعتبار پیش‌فرض', min: 1, max: 3650 });
    if (body.stock_status !== undefined) out.stock_status = V.enumOf(body.stock_status, ['available', 'out_of_stock', 'disabled'], { field: 'وضعیت موجودی' });
    if (body.is_featured !== undefined) out.is_featured = body.is_featured ? 1 : 0;
    if (body.sort_order !== undefined) out.sort_order = V.int(body.sort_order, { field: 'ترتیب', min: -10000, max: 10000 });
    if (body.active !== undefined) out.active = body.active ? 1 : 0;
    if (body.delivery_type !== undefined) out.delivery_type = V.enumOf(body.delivery_type, ['manual', 'api'], { field: 'نحوه تحویل' });
    if (body.has_live_stats !== undefined) out.has_live_stats = body.has_live_stats ? 1 : 0;
    if (body.country_ids !== undefined) out.country_ids = V.optionalArray(body.country_ids, { field: 'کشورها', max: 200, of: (x) => V.int(x, { field: 'country_id', min: 1 }) });
    if (body.image !== undefined) {
      out.image = body.image === '' ? '' : await validateImageDataUrl(body.image);
    }
    if (out.min_volume !== undefined && out.max_volume !== undefined && out.min_volume > out.max_volume) {
      throw badRequest('حداقل حجم نمی‌تواند بیشتر از حداکثر باشد.', 'validation', { field: 'min_volume' });
    }
    return { raw: body, data: out };
  }

  router.post('/api/admin/products', async (ctx) => {
    const user = await guard(ctx);
    const { data } = await readProductBody(ctx, false);
    const now = nowIso();
    const res = await ctx.db.run(
      `INSERT INTO products
         (slug, name_fa, name_en, description, category_id, image, rate_per_gb, min_volume, max_volume,
          min_days, max_days, duration_days, stock_status, is_featured, delivery_type, has_live_stats, sort_order, active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        data.slug,
        data.name_fa,
        data.name_en || '',
        data.description || '',
        data.category_id ?? null,
        data.image || '',
        data.rate_per_gb ?? 0,
        data.min_volume ?? 5,
        data.max_volume ?? 1000,
        data.min_days ?? 1,
        data.max_days ?? 90,
        data.duration_days ?? 30,
        data.stock_status || 'available',
        data.is_featured ?? 0,
        data.delivery_type || 'manual',
        data.has_live_stats ?? 0,
        data.sort_order ?? 0,
        data.active ?? 1,
        now,
        now
      ]
    );
    const id = res?.meta?.last_row_id ?? res?.last_row_id;
    await syncProductCountries(ctx, id, data.country_ids);
    await invalidateCatalog(ctx);
    await audit(ctx, 'product.create', 'product', id, data.slug);
    void user;
    return created({ product: (await getProducts(ctx, { fresh: true, includeInactive: true })).find((p) => p.id === id) });
  });

  router.patch('/api/admin/products/:id', async (ctx) => {
    await guard(ctx);
    const id = Number(ctx.params.id);
    const existing = await ctx.db.get(`SELECT * FROM products WHERE id = ?`, [id]);
    if (!existing) throw notFound('محصول یافت نشد.');
    const { data } = await readProductBody(ctx, true);

    const cols = Object.keys(data).filter((k) => k !== 'country_ids');
    if (cols.length) {
      const sets = cols.map((k) => `${k} = ?`);
      await ctx.db.run(
        `UPDATE products SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`,
        [...cols.map((k) => data[k]), nowIso(), id]
      );
    }
    if (data.country_ids !== undefined) await syncProductCountries(ctx, id, data.country_ids);
    await invalidateCatalog(ctx);
    await audit(ctx, 'product.update', 'product', id, cols.join(','));
    const product = (await getProducts(ctx, { fresh: true, includeInactive: true })).find((p) => p.id === id);
    return ok({ product });
  });

  router.delete('/api/admin/products/:id', async (ctx) => {
    await guard(ctx);
    const id = Number(ctx.params.id);
    const existing = await ctx.db.get(`SELECT slug FROM products WHERE id = ?`, [id]);
    if (!existing) throw notFound('محصول یافت نشد.');
    const used = await ctx.db.get(`SELECT COUNT(*) AS c FROM order_items WHERE product_id = ?`, [id]);
    if (used?.c > 0) {
      // keep history: deactivate instead of deleting referenced rows
      await ctx.db.run(`UPDATE products SET active = 0, stock_status = 'disabled', updated_at = ? WHERE id = ?`, [nowIso(), id]);
      await invalidateCatalog(ctx);
      await audit(ctx, 'product.deactivate', 'product', id, `referenced by ${used.c} orders`);
      return ok({ deactivated: true, reason: 'این محصول در سفارش‌ها استفاده شده و به‌جای حذف، غیرفعال شد.' });
    }
    await ctx.db.run(`DELETE FROM products WHERE id = ?`, [id]);
    await invalidateCatalog(ctx);
    await audit(ctx, 'product.delete', 'product', id, existing.slug);
    return ok({ deleted: true });
  });

  async function syncProductCountries(ctx, productId, countryIds) {
    if (countryIds === undefined) return;
    await ctx.db.run(`DELETE FROM product_countries WHERE product_id = ?`, [productId]);
    const valid = await ctx.db.all(`SELECT id FROM countries`);
    const ids = new Set(valid.map((c) => c.id));
    for (const cid of countryIds) {
      if (ids.has(Number(cid))) {
        await ctx.db.run(`INSERT OR IGNORE INTO product_countries (product_id, country_id) VALUES (?, ?)`, [productId, Number(cid)]);
      }
    }
  }

  /* ================= 6. Categories ================= */
  router.get('/api/admin/categories', async (ctx) => {
    await guard(ctx);
    const items = await ctx.db.all(`SELECT * FROM categories ORDER BY sort_order ASC, id ASC`);
    return ok({ categories: items });
  });

  router.post('/api/admin/categories', async (ctx) => {
    await guard(ctx);
    const body = await readBody(ctx.req);
    const data = {
      slug: V.slug(body.slug, { field: 'اسلاگ' }),
      name_fa: V.str(body.name_fa, { field: 'نام فارسی', min: 1, max: 80 }),
      name_en: V.str(body.name_en || '', { field: 'نام انگلیسی', max: 80, required: false }),
      description: V.safeText(body.description || '', { field: 'توضیحات', max: 2000, required: false }),
      icon: V.str(body.icon || '', { field: 'آیکون', max: 40, required: false }),
      sort_order: V.int(body.sort_order ?? 0, { field: 'ترتیب', min: -10000, max: 10000 }),
      active: body.active === false ? 0 : 1
    };
    const res = await ctx.db.run(
      `INSERT INTO categories (slug, name_fa, name_en, description, icon, sort_order, active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [data.slug, data.name_fa, data.name_en, data.description, data.icon, data.sort_order, data.active, nowIso(), nowIso()]
    );
    await invalidateCatalog(ctx);
    await audit(ctx, 'category.create', 'category', data.slug, data.name_fa);
    return created({ id: res?.meta?.last_row_id ?? res?.last_row_id, category: data });
  });

  router.patch('/api/admin/categories/:id', async (ctx) => {
    await guard(ctx);
    const id = Number(ctx.params.id);
    const existing = await ctx.db.get(`SELECT * FROM categories WHERE id = ?`, [id]);
    if (!existing) throw notFound('دسته‌بندی یافت نشد.');
    const body = await readBody(ctx.req);
    const patch = {};
    if (body.slug !== undefined) patch.slug = V.slug(body.slug, { field: 'اسلاگ' });
    if (body.name_fa !== undefined) patch.name_fa = V.str(body.name_fa, { field: 'نام فارسی', min: 1, max: 80 });
    if (body.name_en !== undefined) patch.name_en = V.str(body.name_en, { field: 'نام انگلیسی', max: 80, required: false });
    if (body.description !== undefined) patch.description = V.safeText(body.description, { field: 'توضیحات', max: 2000, required: false });
    if (body.icon !== undefined) patch.icon = V.str(body.icon, { field: 'آیکون', max: 40, required: false });
    if (body.sort_order !== undefined) patch.sort_order = V.int(body.sort_order, { field: 'ترتیب', min: -10000, max: 10000 });
    if (body.active !== undefined) patch.active = body.active ? 1 : 0;
    const keys = Object.keys(patch);
    if (keys.length) {
      await ctx.db.run(
        `UPDATE categories SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`,
        [...keys.map((k) => patch[k]), nowIso(), id]
      );
    }
    await invalidateCatalog(ctx);
    await audit(ctx, 'category.update', 'category', id, keys.join(','));
    return ok({ category: await ctx.db.get(`SELECT * FROM categories WHERE id = ?`, [id]) });
  });

  router.delete('/api/admin/categories/:id', async (ctx) => {
    await guard(ctx);
    const id = Number(ctx.params.id);
    const existing = await ctx.db.get(`SELECT * FROM categories WHERE id = ?`, [id]);
    if (!existing) throw notFound('دسته‌بندی یافت نشد.');
    const used = await ctx.db.get(`SELECT COUNT(*) AS c FROM products WHERE category_id = ?`, [id]);
    if (used?.c > 0) throw conflict('این دسته‌بندی دارای محصول است. ابتدا محصولات را منتقل یا غیرفعال کنید.', 'category_in_use');
    await ctx.db.run(`DELETE FROM categories WHERE id = ?`, [id]);
    await invalidateCatalog(ctx);
    await audit(ctx, 'category.delete', 'category', id, existing.slug);
    return ok({ deleted: true });
  });

  /* ================= 7. Countries ================= */
  router.get('/api/admin/countries', async (ctx) => {
    await guard(ctx);
    const items = await ctx.db.all(`SELECT * FROM countries ORDER BY sort_order ASC, id ASC`);
    return ok({ countries: items });
  });

  router.post('/api/admin/countries', async (ctx) => {
    await guard(ctx);
    const body = await readBody(ctx.req);
    const data = {
      slug: V.slug(body.slug, { field: 'اسلاگ' }),
      name_fa: V.str(body.name_fa, { field: 'نام فارسی', min: 1, max: 80 }),
      name_en: V.str(body.name_en || '', { field: 'نام انگلیسی', max: 80, required: false }),
      note: V.safeText(body.note || '', { field: 'توضیح', max: 200, required: false }),
      flag: V.str(body.flag || '', { field: 'پرچم', max: 8, required: false }),
      sort_order: V.int(body.sort_order ?? 0, { field: 'ترتیب', min: -10000, max: 10000 }),
      active: body.active === false ? 0 : 1
    };
    const res = await ctx.db.run(
      `INSERT INTO countries (slug, name_fa, name_en, note, flag, sort_order, active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [data.slug, data.name_fa, data.name_en, data.note, data.flag, data.sort_order, data.active, nowIso(), nowIso()]
    );
    await invalidateCatalog(ctx);
    await audit(ctx, 'country.create', 'country', data.slug, data.name_fa);
    return created({ id: res?.meta?.last_row_id ?? res?.last_row_id, country: data });
  });

  router.patch('/api/admin/countries/:id', async (ctx) => {
    await guard(ctx);
    const id = Number(ctx.params.id);
    const existing = await ctx.db.get(`SELECT * FROM countries WHERE id = ?`, [id]);
    if (!existing) throw notFound('کشور یافت نشد.');
    const body = await readBody(ctx.req);
    const patch = {};
    if (body.slug !== undefined) patch.slug = V.slug(body.slug, { field: 'اسلاگ' });
    if (body.name_fa !== undefined) patch.name_fa = V.str(body.name_fa, { field: 'نام فارسی', min: 1, max: 80 });
    if (body.name_en !== undefined) patch.name_en = V.str(body.name_en, { field: 'نام انگلیسی', max: 80, required: false });
    if (body.note !== undefined) patch.note = V.safeText(body.note, { field: 'توضیح', max: 200, required: false });
    if (body.flag !== undefined) patch.flag = V.str(body.flag, { field: 'پرچم', max: 8, required: false });
    if (body.sort_order !== undefined) patch.sort_order = V.int(body.sort_order, { field: 'ترتیب', min: -10000, max: 10000 });
    if (body.active !== undefined) patch.active = body.active ? 1 : 0;
    const keys = Object.keys(patch);
    if (keys.length) {
      await ctx.db.run(
        `UPDATE countries SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`,
        [...keys.map((k) => patch[k]), nowIso(), id]
      );
    }
    await invalidateCatalog(ctx);
    await audit(ctx, 'country.update', 'country', id, keys.join(','));
    return ok({ country: await ctx.db.get(`SELECT * FROM countries WHERE id = ?`, [id]) });
  });

  router.delete('/api/admin/countries/:id', async (ctx) => {
    await guard(ctx);
    const id = Number(ctx.params.id);
    const existing = await ctx.db.get(`SELECT * FROM countries WHERE id = ?`, [id]);
    if (!existing) throw notFound('کشور یافت نشد.');
    const used = await ctx.db.get(`SELECT COUNT(*) AS c FROM order_items WHERE country_id = ?`, [id]);
    if (used?.c > 0) {
      await ctx.db.run(`UPDATE countries SET active = 0, updated_at = ? WHERE id = ?`, [nowIso(), id]);
      await invalidateCatalog(ctx);
      await audit(ctx, 'country.deactivate', 'country', id, existing.slug);
      return ok({ deactivated: true, reason: 'این کشور در سفارش‌ها ثبت شده و غیرفعال شد.' });
    }
    await ctx.db.run(`DELETE FROM countries WHERE id = ?`, [id]);
    await invalidateCatalog(ctx);
    await audit(ctx, 'country.delete', 'country', id, existing.slug);
    return ok({ deleted: true });
  });

  /* ================= 8. Users ================= */
  router.get('/api/admin/users', async (ctx) => {
    await guard(ctx);
    const q = ctx.url.searchParams.get('q') || '';
    const role = ctx.url.searchParams.get('role') || '';
    const limit = Math.min(500, Number(ctx.url.searchParams.get('limit') || 100));
    const offset = Number(ctx.url.searchParams.get('offset') || 0);
    const where = [];
    const args = [];
    if (q) {
      where.push('(u.email LIKE ? OR u.name LIKE ? OR u.phone LIKE ?)');
      args.push(`%${q}%`, `%${q}%`, `%${q}%`);
    }
    if (role) {
      where.push('u.role = ?');
      args.push(role);
    }
    const rows = await ctx.db.all(
      `SELECT u.id, u.email, u.name, u.phone, u.role, u.status, u.created_at, u.last_login_at,
              COALESCE(w.balance, 0) AS wallet_balance
         FROM users u LEFT JOIN wallets w ON w.user_id = u.id
         ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY u.id DESC LIMIT ? OFFSET ?`,
      [...args, limit, offset]
    );
    const total = await ctx.db.get(`SELECT COUNT(*) AS c FROM users u ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`, args);
    return ok({ users: rows, total: total?.c || 0 });
  });

  router.patch('/api/admin/users/:id', async (ctx) => {
    const admin = await guard(ctx);
    const id = Number(ctx.params.id);
    const target = await ctx.db.get(`SELECT * FROM users WHERE id = ?`, [id]);
    if (!target) throw notFound('کاربر یافت نشد.');
    const body = await readBody(ctx.req);

    // Only a super admin may create/change admins (including themselves' peers).
    const wantsRoleChange = body.role !== undefined && body.role !== target.role;
    if (wantsRoleChange) {
      if (admin.role !== 'admin') throw forbidden('فقط مدیر ارشد می‌تواند سطح دسترسی را تغییر دهد.');
      if (body.role === 'admin' && admin.id === target.id) throw badRequest('خودتان را نمی‌توانید ارتقا دهید.', 'validation');
      V.enumOf(body.role, ['customer', 'staff', 'admin'], { field: 'نقش' });
    }
    if (body.status !== undefined && admin.role !== 'admin' && admin.id !== target.id) {
      throw forbidden('فقط مدیر ارشد می‌تواند وضعیت حساب را تغییر دهد.');
    }
    if (target.role === 'admin' && admin.role !== 'admin' && (body.role !== undefined || body.status !== undefined)) {
      throw forbidden('ویرایش حساب مدیر ارشد مجاز نیست.');
    }

    const patch = {};
    if (body.name !== undefined) patch.name = V.safeText(body.name, { field: 'نام', max: 80, required: false });
    if (body.phone !== undefined) patch.phone = V.phone(body.phone);
    if (body.role !== undefined) patch.role = V.enumOf(body.role, ['customer', 'staff', 'admin'], { field: 'نقش' });
    if (body.status !== undefined) patch.status = V.enumOf(body.status, ['active', 'suspended'], { field: 'وضعیت' });
    if (body.password) {
      patch.password_hash = await hashPassword(V.password(body.password, { field: 'رمز عبور' }));
      await ctx.db.run(`DELETE FROM sessions WHERE user_id = ?`, [id]); // force re-login
    }
    const keys = Object.keys(patch);
    if (keys.length) {
      await ctx.db.run(
        `UPDATE users SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`,
        [...keys.map((k) => patch[k]), nowIso(), id]
      );
    }
    await audit(ctx, 'user.update', 'user', id, `${target.email} | ${keys.join(',')}`);
    const updated = await ctx.db.get(
      `SELECT u.id, u.email, u.name, u.phone, u.role, u.status, u.created_at, u.last_login_at FROM users u WHERE u.id = ?`,
      [id]
    );
    return ok({ user: updated });
  });

  router.post('/api/admin/users', async (ctx) => {
    const admin = await guard(ctx);
    if (admin.role !== 'admin') throw forbidden('فقط مدیر ارشد می‌تواند حساب مدیر بسازد.');
    const body = await readBody(ctx.req);
    const email = V.email(body.email);
    const role = V.enumOf(body.role || 'staff', ['customer', 'staff', 'admin'], { field: 'نقش' });
    const name = V.safeText(body.name || '', { field: 'نام', max: 80, required: false }) || email.split('@')[0];
    const hash = await hashPassword(V.password(body.password, { field: 'رمز عبور' }));
    const existing = await ctx.db.get(`SELECT id FROM users WHERE email = ?`, [email]);
    if (existing) throw conflict('این ایمیل قبلاً ثبت شده است.', 'email_taken');
    const res = await ctx.db.run(
      `INSERT INTO users (email, password_hash, name, role, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'active', ?, ?)`,
      [email, hash, name, role, nowIso(), nowIso()]
    );
    const id = res?.meta?.last_row_id ?? res?.last_row_id;
    await ctx.db.run(`INSERT OR IGNORE INTO wallets (user_id, balance, updated_at) VALUES (?, 0, ?)`, [id, nowIso()]);
    await audit(ctx, 'user.create', 'user', id, `${email} as ${role}`);
    return created({ user: { id, email, name, role, status: 'active' } });
  });

  /* ================= 9-10. Orders ================= */
  router.get('/api/admin/orders', async (ctx) => {
    await guard(ctx);
    const result = await listAllOrders(ctx, {
      status: ctx.url.searchParams.get('status') || '',
      q: ctx.url.searchParams.get('q') || '',
      limit: Math.min(500, Number(ctx.url.searchParams.get('limit') || 100)),
      offset: Number(ctx.url.searchParams.get('offset') || 0)
    });
    return ok(result);
  });

  router.get('/api/admin/orders/:id', async (ctx) => {
    await guard(ctx);
    const order = await getOrder(ctx, Number(ctx.params.id));
    const user = await ctx.db.get(
      `SELECT id, email, name, phone FROM users WHERE id = ?`,
      [order.user_id]
    );
    const subs = await ctx.db.all(`SELECT * FROM subscriptions WHERE order_id = ?`, [order.id]);
    const receipts = await ctx.db.all(`SELECT * FROM receipts WHERE order_id = ? ORDER BY id DESC`, [order.id]);
    return ok({ order, user, subscriptions: subs, receipts });
  });

  router.patch('/api/admin/orders/:id/status', async (ctx) => {
    await guard(ctx);
    const body = await readBody(ctx.req);
    const status = V.enumOf(
      body.status,
      ['pending_payment', 'awaiting_review', 'paid', 'active', 'completed', 'rejected', 'cancelled', 'refunded'],
      { field: 'وضعیت' }
    );
    const order = await setOrderStatus(ctx, Number(ctx.params.id), status, { reason: String(body.reason || '') });
    return ok({ order });
  });

  /* ================= 12. Delivery ================= */
  router.post('/api/admin/orders/:id/deliver', async (ctx) => {
    await guard(ctx);
    const body = await readBody(ctx.req, 2_500_000);
    let fileData = '';
    let fileName = '';
    if (body.config_file_data) {
      fileData = validateConfigFile(body.config_file_data);
      fileName = V.str(body.config_file_name || 'config.txt', { field: 'نام فایل', max: 200, required: false });
    }
    const order = await deliverOrder(ctx, Number(ctx.params.id), {
      config_text: String(body.config_text || '').slice(0, 20000),
      config_file_name: fileName,
      config_file_data: fileData
    });
    return ok({ order, message: 'سفارش تحویل داده شد و اشتراک فعال شد.' });
  });

  /* ================= 11. Receipts ================= */
  router.get('/api/admin/receipts', async (ctx) => {
    await guard(ctx);
    const status = ctx.url.searchParams.get('status') || '';
    const q = ctx.url.searchParams.get('q') || '';
    const limit = Math.min(500, Number(ctx.url.searchParams.get('limit') || 100));
    const offset = Number(ctx.url.searchParams.get('offset') || 0);
    const where = [];
    const args = [];
    if (status) {
      where.push('r.status = ?');
      args.push(status);
    }
    if (q) {
      where.push('(r.receipt_no LIKE ? OR r.tracking_no LIKE ? OR u.email LIKE ? OR u.name LIKE ? OR o.order_no LIKE ?)');
      args.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
    }
    const rows = await ctx.db.all(
      `SELECT r.*, u.email AS user_email, u.name AS user_name, o.order_no, o.status AS order_status, o.customer_note
         FROM receipts r
         JOIN users u ON u.id = r.user_id
         LEFT JOIN orders o ON o.id = r.order_id
         ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY r.id DESC LIMIT ? OFFSET ?`,
      [...args, limit, offset]
    );
    const total = await ctx.db.get(
      `SELECT COUNT(*) AS c FROM receipts r JOIN users u ON u.id = r.user_id LEFT JOIN orders o ON o.id = r.order_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`,
      args
    );
    const pending = await ctx.db.get(`SELECT COUNT(*) AS c, COALESCE(SUM(amount),0) AS a FROM receipts WHERE status = 'pending'`);
    return ok({ receipts: rows, total: total?.c || 0, pending_count: pending?.c || 0, pending_amount: pending?.a || 0 });
  });

  router.post('/api/admin/receipts/:id/approve', async (ctx) => {
    await guard(ctx);
    const body = await readBody(ctx.req).catch(() => ({}));
    const receipt = await approveReceipt(ctx, Number(ctx.params.id), { note: String(body.note || '') });
    await invalidateStats(ctx);
    return ok({ receipt, message: 'رسید تأیید شد.' });
  });

  router.post('/api/admin/receipts/:id/reject', async (ctx) => {
    await guard(ctx);
    const body = await readBody(ctx.req);
    const receipt = await rejectReceipt(ctx, Number(ctx.params.id), { reason: String(body.reason || '') });
    await invalidateStats(ctx);
    return ok({ receipt, message: 'رسید رد شد.' });
  });

  router.patch('/api/admin/receipts/:id', async (ctx) => {
    await guard(ctx);
    const body = await readBody(ctx.req);
    const receipt = await updateReceipt(ctx, Number(ctx.params.id), body);
    return ok({ receipt });
  });

  /* ================= 13-14. Wallets & transactions ================= */
  router.get('/api/admin/wallets', async (ctx) => {
    await guard(ctx);
    const q = ctx.url.searchParams.get('q') || '';
    const rows = await ctx.db.all(
      `SELECT w.*, u.email, u.name FROM wallets w JOIN users u ON u.id = w.user_id
        ${q ? 'WHERE u.email LIKE ? OR u.name LIKE ?' : ''}
        ORDER BY w.balance DESC LIMIT 300`,
      q ? [`%${q}%`, `%${q}%`] : []
    );
    const total = await ctx.db.get(`SELECT COALESCE(SUM(balance),0) AS total FROM wallets`);
    return ok({ wallets: rows, total_balance: total?.total || 0 });
  });

  router.post('/api/admin/wallets/:userId/adjust', async (ctx) => {
    await guard(ctx);
    const userId = Number(ctx.params.userId);
    const body = await readBody(ctx.req);
    const amount = V.int(body.amount, { field: 'مبلغ', min: 1, max: 100_000_000 });
    const direction = V.enumOf(body.direction, ['credit', 'debit'], { field: 'نوع' });
    const reason = V.safeText(body.reason || '', { field: 'دلیل', min: 3, max: 500 });
    const target = await ctx.db.get(`SELECT id, email FROM users WHERE id = ?`, [userId]);
    if (!target) throw notFound('کاربر یافت نشد.');

    const result = await moveWallet(ctx, {
      userId,
      amount,
      direction,
      type: direction === 'credit' ? 'adjustment' : 'purchase',
      description: `تنظیم دستی مدیر: ${reason}`,
      createdBy: ctx.user.id,
      allowNegative: false
    });
    await audit(ctx, 'wallet.adjust', 'user', userId, `${direction} ${amount} | ${reason}`);
    await invalidateStats(ctx);
    return ok({ balance: result.balance, message: 'موجودی به‌روزرسانی شد.' });
  });

  router.get('/api/admin/transactions', async (ctx) => {
    await guard(ctx);
    const limit = Math.min(500, Number(ctx.url.searchParams.get('limit') || 100));
    const offset = Number(ctx.url.searchParams.get('offset') || 0);
    const type = ctx.url.searchParams.get('type') || '';
    const rows = await ctx.db.all(
      `SELECT t.*, u.email, u.name FROM wallet_transactions t JOIN users u ON u.id = t.user_id
        ${type ? 'WHERE t.type = ?' : ''}
        ORDER BY t.id DESC LIMIT ? OFFSET ?`,
      type ? [type, limit, offset] : [limit, offset]
    );
    return ok({ transactions: rows });
  });

  /* ================= 15. Subscriptions ================= */
  router.get('/api/admin/subscriptions', async (ctx) => {
    await guard(ctx);
    const result = await adminListSubscriptions(ctx, {
      status: ctx.url.searchParams.get('status') || '',
      q: ctx.url.searchParams.get('q') || '',
      limit: Math.min(500, Number(ctx.url.searchParams.get('limit') || 100)),
      offset: Number(ctx.url.searchParams.get('offset') || 0)
    });
    return ok(result);
  });

  router.post('/api/admin/subscriptions', async (ctx) => {
    await guard(ctx);
    const body = await readBody(ctx.req, 2_500_000);
    const sub = await adminUpsertSubscription(ctx, body);
    await invalidateStats(ctx);
    return created({ subscription: sub });
  });

  router.patch('/api/admin/subscriptions/:id', async (ctx) => {
    await guard(ctx);
    const body = await readBody(ctx.req, 2_500_000);
    body.id = Number(ctx.params.id);
    const sub = await adminUpsertSubscription(ctx, body);
    return ok({ subscription: sub });
  });

  router.delete('/api/admin/subscriptions/:id', async (ctx) => {
    await guard(ctx);
    const result = await adminDeleteSubscription(ctx, Number(ctx.params.id));
    await invalidateStats(ctx);
    return ok(result);
  });

  /* ================= 16. Discount codes ================= */
  router.get('/api/admin/discounts', async (ctx) => {
    await guard(ctx);
    const items = await ctx.db.all(`SELECT * FROM discount_codes ORDER BY id DESC`);
    return ok({ discounts: items });
  });

  router.post('/api/admin/discounts', async (ctx) => {
    await guard(ctx);
    const body = await readBody(ctx.req);
    const data = {
      code: V.code(body.code, { field: 'کد تخفیف' }),
      type: V.enumOf(body.type || 'percent', ['percent', 'fixed'], { field: 'نوع' }),
      value: V.int(body.value, { field: 'مقدار', min: 1, max: 100_000_000 }),
      max_uses: V.int(body.max_uses ?? 0, { field: 'سقف استفاده', min: 0, max: 1_000_000 }),
      min_amount: V.int(body.min_amount ?? 0, { field: 'حداقل مبلغ', min: 0, max: 100_000_000 }),
      expires_at: body.expires_at ? V.str(body.expires_at, { field: 'تاریخ انقضا', max: 40 }) : null,
      active: body.active === false ? 0 : 1
    };
    if (data.type === 'percent' && data.value > 100) throw badRequest('درصد تخفیف نمی‌تواند بیشتر از ۱۰۰ باشد.', 'validation');
    const res = await ctx.db.run(
      `INSERT INTO discount_codes (code, type, value, max_uses, min_amount, expires_at, active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [data.code, data.type, data.value, data.max_uses, data.min_amount, data.expires_at, data.active, nowIso(), nowIso()]
    );
    await audit(ctx, 'discount.create', 'discount', data.code, `${data.type} ${data.value}`);
    return created({ id: res?.meta?.last_row_id ?? res?.last_row_id, discount: data });
  });

  router.patch('/api/admin/discounts/:id', async (ctx) => {
    await guard(ctx);
    const id = Number(ctx.params.id);
    const existing = await ctx.db.get(`SELECT * FROM discount_codes WHERE id = ?`, [id]);
    if (!existing) throw notFound('کد تخفیف یافت نشد.');
    const body = await readBody(ctx.req);
    const patch = {};
    if (body.type !== undefined) patch.type = V.enumOf(body.type, ['percent', 'fixed'], { field: 'نوع' });
    if (body.value !== undefined) patch.value = V.int(body.value, { field: 'مقدار', min: 1, max: 100_000_000 });
    if (body.max_uses !== undefined) patch.max_uses = V.int(body.max_uses, { field: 'سقف', min: 0, max: 1_000_000 });
    if (body.min_amount !== undefined) patch.min_amount = V.int(body.min_amount, { field: 'حداقل', min: 0, max: 100_000_000 });
    if (body.expires_at !== undefined) patch.expires_at = body.expires_at ? String(body.expires_at).slice(0, 40) : null;
    if (body.active !== undefined) patch.active = body.active ? 1 : 0;
    const keys = Object.keys(patch);
    if (keys.length) {
      await ctx.db.run(
        `UPDATE discount_codes SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`,
        [...keys.map((k) => patch[k]), nowIso(), id]
      );
    }
    await audit(ctx, 'discount.update', 'discount', id, keys.join(','));
    return ok({ discount: await ctx.db.get(`SELECT * FROM discount_codes WHERE id = ?`, [id]) });
  });

  router.delete('/api/admin/discounts/:id', async (ctx) => {
    await guard(ctx);
    const id = Number(ctx.params.id);
    const existing = await ctx.db.get(`SELECT * FROM discount_codes WHERE id = ?`, [id]);
    if (!existing) throw notFound('کد تخفیف یافت نشد.');
    await ctx.db.run(`DELETE FROM discount_codes WHERE id = ?`, [id]);
    await audit(ctx, 'discount.delete', 'discount', id, existing.code);
    return ok({ deleted: true });
  });

  /* ================= 16-17. Settings ================= */
  router.get('/api/admin/settings', async (ctx) => {
    await guard(ctx);
    const settings = await getSettings(ctx, { fresh: true });
    return ok({ settings });
  });

  router.patch('/api/admin/settings', async (ctx) => {
    // Store/financial settings (card number, payment switches) are super-admin only.
    await requireSuperAdmin(ctx);
    const body = await readBody(ctx.req);
    const allowed = [
      'store_name', 'store_tagline', 'store_description', 'contact_email', 'contact_phone',
      'telegram', 'instagram', 'card_number', 'card_holder', 'bank_name',
      'min_topup_toman', 'max_topup_toman', 'wallet_enabled', 'card_payment_enabled',
      'gateway_enabled', 'gateway_name', 'gateway_merchant_id', 'gateway_docs',
      'maintenance_mode', 'announcement', 'delivery_note'
    ];
    const patch = {};
    for (const k of allowed) {
      if (body[k] !== undefined) patch[k] = body[k];
    }
    if (patch.card_number !== undefined && patch.card_number) {
      patch.card_number = V.str(patch.card_number, { field: 'شماره کارت', max: 30 }).replace(/[^\d-]/g, '');
    }
    const settings = await setSettings(ctx, patch);
    await audit(ctx, 'settings.update', 'settings', 'store', Object.keys(patch).join(','));
    return ok({ settings });
  });

  /* ================= 19-20. Reports & exports ================= */
  router.get('/api/admin/export/:entity', async (ctx) => {
    await guard(ctx);
    const entity = ctx.params.entity;
    const format = (ctx.url.searchParams.get('format') || 'csv').toLowerCase();
    if (!['csv', 'json'].includes(format)) throw badRequest('فرمت خروجی فقط csv یا json است.', 'validation');

    let rows = [];
    let name = entity;
    if (entity === 'orders') {
      rows = await ctx.db.all(
        `SELECT o.order_no, u.email, o.status, o.payment_method, o.payment_status, o.subtotal, o.discount_amount, o.total,
                o.discount_code, o.created_at, o.paid_at, o.delivered_at
           FROM orders o JOIN users u ON u.id = o.user_id ORDER BY o.id DESC LIMIT 10000`
      );
    } else if (entity === 'receipts') {
      rows = await ctx.db.all(
        `SELECT r.receipt_no, r.amount, r.status, r.tracking_no, r.created_at, r.reviewed_at, u.email, o.order_no
           FROM receipts r JOIN users u ON u.id = r.user_id LEFT JOIN orders o ON o.id = r.order_id
          ORDER BY r.id DESC LIMIT 10000`
      );
    } else if (entity === 'transactions') {
      rows = await ctx.db.all(
        `SELECT t.id, u.email, t.direction, t.amount, t.balance_after, t.type, t.description, t.reference, t.created_at
           FROM wallet_transactions t JOIN users u ON u.id = t.user_id ORDER BY t.id DESC LIMIT 10000`
      );
    } else if (entity === 'users') {
      rows = await ctx.db.all(
        `SELECT u.id, u.email, u.name, u.phone, u.role, u.status, u.created_at, u.last_login_at, COALESCE(w.balance,0) AS wallet_balance
           FROM users u LEFT JOIN wallets w ON w.user_id = u.id ORDER BY u.id DESC LIMIT 10000`
      );
    } else if (entity === 'subscriptions') {
      rows = await ctx.db.all(
        `SELECT s.id, u.email, s.product_name, s.country_name, s.volume_gb, s.duration_days, s.status, s.start_at, s.end_at, s.created_at
           FROM subscriptions s JOIN users u ON u.id = s.user_id ORDER BY s.id DESC LIMIT 10000`
      );
    } else if (entity === 'products') {
      rows = await ctx.db.all(`SELECT * FROM products ORDER BY id LIMIT 10000`);
    } else {
      throw notFound('موجودیت خروجی نامعتبر است.');
    }

    await audit(ctx, 'export', entity, format, `${rows.length} rows`);

    if (format === 'json') {
      return new Response(JSON.stringify(rows, null, 2), {
        status: 200,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'content-disposition': `attachment; filename="at-server-${name}-${Date.now()}.json"`,
          'cache-control': 'no-store'
        }
      });
    }

    if (rows.length === 0) {
      return new Response('id\n', {
        status: 200,
        headers: {
          'content-type': 'text/csv; charset=utf-8',
          'content-disposition': `attachment; filename="at-server-${name}.csv"`
        }
      });
    }
    const headers = Object.keys(rows[0]);
    const esc = (v) => {
      if (v === null || v === undefined) return '';
      const s = String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const csv = [headers.join(','), ...rows.map((r) => headers.map((h) => esc(r[h])).join(','))].join('\n');
    return new Response(`\uFEFF${csv}`, {
      status: 200,
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="at-server-${name}-${Date.now()}.csv"`,
        'cache-control': 'no-store'
      }
    });
  });

  /* ================= bootstrap admin ================= */
  router.get('/api/admin/bootstrap', async (ctx) => {
    // 1) If secrets are configured, create the first admin automatically (server-side only).
    if (ctx.env.ADMIN_EMAIL && ctx.env.ADMIN_PASSWORD) {
      const existing = await ctx.db.get(`SELECT COUNT(*) AS c FROM users WHERE role = 'admin'`);
      if (Number(existing?.c || 0) === 0) {
        try {
          const hash = await hashPassword(V.password(ctx.env.ADMIN_PASSWORD, { field: 'رمز عبور' }));
          const email = V.email(ctx.env.ADMIN_EMAIL);
          const res = await ctx.db.run(
            `INSERT INTO users (email, password_hash, name, role, status, created_at, updated_at)
             VALUES (?, ?, 'مدیر ارشد', 'admin', 'active', ?, ?)`,
            [email, hash, nowIso(), nowIso()]
          );
          const id = res?.meta?.last_row_id ?? res?.last_row_id;
          await ctx.db.run(`INSERT OR IGNORE INTO wallets (user_id, balance, updated_at) VALUES (?, 0, ?)`, [id, nowIso()]);
          await logActivity(ctx, { action: 'admin.bootstrap', entity: 'user', entityId: String(id), detail: `${email} (from secrets)` });
        } catch (e) {
          console.error('auto bootstrap failed', e?.message || e);
        }
      }
    }
    const count = await ctx.db.get(`SELECT COUNT(*) AS c FROM users WHERE role = 'admin'`);
    const hasSecret = !!ctx.env.SESSION_SECRET;
    return ok({ needs_admin: Number(count?.c || 0) === 0, has_secret: hasSecret });
  }, { public: true });

  router.post('/api/admin/bootstrap', async (ctx) => {
    const count = await ctx.db.get(`SELECT COUNT(*) AS c FROM users WHERE role = 'admin'`);
    if (Number(count?.c || 0) > 0) throw conflict('حساب مدیر از قبل ساخته شده است.', 'exists');
    const body = await readBody(ctx.req);
    const email = V.email(body.email);
    const hash = await hashPassword(V.password(body.password, { field: 'رمز عبور' }));
    const name = V.safeText(body.name || 'مدیر', { field: 'نام', max: 80, required: false });
    const res = await ctx.db.run(
      `INSERT INTO users (email, password_hash, name, role, status, created_at, updated_at)
       VALUES (?, ?, ?, 'admin', 'active', ?, ?)`,
      [email, hash, name, nowIso(), nowIso()]
    );
    const id = res?.meta?.last_row_id ?? res?.last_row_id;
    await ctx.db.run(`INSERT OR IGNORE INTO wallets (user_id, balance, updated_at) VALUES (?, 0, ?)`, [id, nowIso()]);
    await logActivity(ctx, { action: 'admin.bootstrap', entity: 'user', entityId: String(id), detail: email, ip: clientIp(ctx.req) });
    return created({ user: { id, email, role: 'admin' }, message: 'حساب مدیر ساخته شد. حالا وارد شوید.' });
  }, { public: true });
}
