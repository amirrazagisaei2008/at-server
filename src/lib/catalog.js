// Catalog reads (categories, countries, products) with KV cache + admin invalidation.

import { KEYS } from './cache.js';

export async function invalidateCatalog(ctx) {
  await ctx.cache.del(KEYS.catalog);
  await ctx.cache.del(KEYS.products);
  await ctx.cache.del(KEYS.categories);
  await ctx.cache.del(KEYS.countries);
  await ctx.cache.del(KEYS.homepage);
}

function mapCountry(r) {
  return {
    id: r.id,
    slug: r.slug,
    name_fa: r.name_fa,
    name_en: r.name_en,
    note: r.note,
    flag: r.flag,
    sort_order: r.sort_order
  };
}

function mapCategory(r) {
  return {
    id: r.id,
    slug: r.slug,
    name_fa: r.name_fa,
    name_en: r.name_en,
    description: r.description,
    icon: r.icon,
    sort_order: r.sort_order
  };
}

function mapProduct(r, countryIds = null) {
  return {
    id: r.id,
    slug: r.slug,
    name_fa: r.name_fa,
    name_en: r.name_en,
    description: r.description,
    category_id: r.category_id,
    category_slug: r.category_slug || '',
    category_name: r.category_name || '',
    image: r.image || '',
    rate_per_gb: r.rate_per_gb,
    min_volume: r.min_volume,
    max_volume: r.max_volume,
    min_days: r.min_days,
    max_days: r.max_days,
    duration_days: r.duration_days,
    stock_status: r.stock_status,
    is_featured: !!r.is_featured,
    has_live_stats: !!r.has_live_stats,
    sort_order: r.sort_order,
    active: !!r.active,
    ...(countryIds ? { country_ids: countryIds } : {})
  };
}

export async function getCategories(ctx, { fresh = false } = {}) {
  if (!fresh) {
    const c = await ctx.cache.getJson(KEYS.categories, null);
    if (c) return c;
  }
  const rows = await ctx.db.all(
    `SELECT * FROM categories WHERE active = 1 ORDER BY sort_order ASC, id ASC`
  );
  const list = rows.map(mapCategory);
  await ctx.cache.setJson(KEYS.categories, list, 120);
  return list;
}

export async function getCountries(ctx, { fresh = false } = {}) {
  if (!fresh) {
    const c = await ctx.cache.getJson(KEYS.countries, null);
    if (c) return c;
  }
  const rows = await ctx.db.all(
    `SELECT * FROM countries WHERE active = 1 ORDER BY sort_order ASC, id ASC`
  );
  const list = rows.map(mapCountry);
  await ctx.cache.setJson(KEYS.countries, list, 120);
  return list;
}

const PRODUCT_SELECT = `
  SELECT p.*, c.slug AS category_slug, c.name_fa AS category_name
    FROM products p
    LEFT JOIN categories c ON c.id = p.category_id`;

export async function getProducts(ctx, { fresh = false, includeInactive = false } = {}) {
  const key = includeInactive ? `${KEYS.products}:all` : KEYS.products;
  if (!fresh) {
    const c = await ctx.cache.getJson(key, null);
    if (c) return c;
  }
  const where = includeInactive ? '' : 'WHERE p.active = 1';
  const rows = await ctx.db.all(`${PRODUCT_SELECT} ${where} ORDER BY p.sort_order ASC, p.id ASC`);
  const links = await ctx.db.all(`SELECT product_id, country_id FROM product_countries`);
  const byProduct = new Map();
  for (const l of links) {
    if (!byProduct.has(l.product_id)) byProduct.set(l.product_id, []);
    byProduct.get(l.product_id).push(l.country_id);
  }
  const list = rows.map((r) => mapProduct(r, byProduct.get(r.id) || []));
  await ctx.cache.setJson(key, list, 120);
  return list;
}

export async function getProductById(ctx, id, { fresh = false } = {}) {
  const list = await getProducts(ctx, { fresh, includeInactive: true });
  return list.find((p) => p.id === Number(id)) || null;
}

export async function getProductBySlug(ctx, slug, { fresh = false } = {}) {
  const list = await getProducts(ctx, { fresh, includeInactive: false });
  return list.find((p) => p.slug === slug) || null;
}

/** Full homepage payload (cached as one blob). */
export async function getHomepage(ctx, { fresh = false } = {}) {
  if (!fresh) {
    const c = await ctx.cache.getJson(KEYS.homepage, null);
    if (c) return c;
  }
  const [categories, countries, products] = await Promise.all([
    getCategories(ctx, { fresh }),
    getCountries(ctx, { fresh }),
    getProducts(ctx, { fresh })
  ]);
  const payload = {
    categories,
    countries,
    products: products.map((p) => ({ ...p, image: p.image && p.image.length < 4000 ? p.image : '' })),
    featured: products.filter((p) => p.is_featured),
    // No fake uptime/ping/delivery numbers. Live metrics only exist when a real
    // monitoring source is configured (has_live_stats = 1 on the product).
    live_stats: { available: products.some((p) => p.has_live_stats) },
    generated_at: new Date().toISOString()
  };
  await ctx.cache.setJson(KEYS.homepage, payload, 60);
  return payload;
}
