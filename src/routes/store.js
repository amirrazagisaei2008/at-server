// Public store API: homepage payload, catalog, product detail, quote, meta/health.

import { ok, readBody } from '../lib/http.js';
import { notFound, badRequest } from '../lib/errors.js';
import { getHomepage, getCategories, getCountries, getProducts, getProductBySlug } from '../lib/catalog.js';
import { quotePlan } from '../services/pricing.js';
import { getSettings, publicSettings } from '../lib/settings.js';

export function registerStoreRoutes(router) {
  router.get('/api/health', () => ok({ status: 'ok', ts: new Date().toISOString() }), { public: true });

  router.get('/api/store/homepage', async (ctx) => {
    const home = await getHomepage(ctx);
    const settings = await getSettings(ctx);
    return ok({ ...home, settings: publicSettings(settings) });
  }, { public: true });

  router.get('/api/store/categories', async (ctx) => ok({ categories: await getCategories(ctx) }), { public: true });
  router.get('/api/store/countries', async (ctx) => ok({ countries: await getCountries(ctx) }), { public: true });
  router.get('/api/store/products', async (ctx) => ok({ products: await getProducts(ctx) }), { public: true });

  router.get('/api/store/products/:slug', async (ctx) => {
    const product = await getProductBySlug(ctx, ctx.params.slug);
    if (!product) throw notFound('محصول یافت نشد.');
    const countries = await getCountries(ctx);
    const allowed = Array.isArray(product.country_ids) && product.country_ids.length
      ? countries.filter((c) => product.country_ids.includes(c.id))
      : countries;
    return ok({ product: { ...product, countries: allowed } });
  }, { public: true });

  /** Live price preview — same maths as checkout, so the client can never drift. */
  router.post('/api/store/quote', async (ctx) => {
    const body = await readBody(ctx.req);
    const q = await quotePlan(ctx, {
      product_id: body.product_id,
      country_id: body.country_id,
      volume: body.volume,
      duration_days: body.duration_days,
      quantity: body.quantity || 1
    });
    return ok({
      product_id: q.product.id,
      product_name: q.product.name_fa,
      country: { id: q.country.id, name: q.country.name_fa, flag: q.country.flag, note: q.country.note },
      volume: Number(body.volume),
      duration_days: Number(body.duration_days),
      rate_per_gb: q.product.rate_per_gb,
      unit_price: q.unitPrice,
      line_total: q.lineTotal,
      formula: `${body.volume} گیگ × ${Number(q.product.rate_per_gb).toLocaleString('en-US')} تومان`
    });
  }, { public: true });

  /** Site metadata for SEO / the SPA shell. */
  router.get('/api/meta', async (ctx) => {
    const s = await getSettings(ctx);
    return ok({
      store: publicSettings(s),
      currency: { code: 'IRR', label: 'تومان', symbol: 'ت' },
      categories: (await getCategories(ctx)).map((c) => ({ slug: c.slug, name: c.name_fa })),
      routes: {
        home: '/',
        store: '/#store',
        cart: '/#cart',
        account: '/#account',
        admin: '/admin'
      },
      payment: {
        methods: ['wallet', 'card'],
        gateway_enabled: !!s.gateway_enabled,
        gateway_note: s.gateway_docs
      }
    });
  }, { public: true });
}
