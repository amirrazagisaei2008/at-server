// Store settings: D1 is the source of truth, KV is a read cache.

import { KEYS } from './cache.js';

const DEFAULTS = {
  store_name: 'AT server',
  store_tagline: 'فروشگاه سرور و VPN',
  store_description:
    'AT server — فروش سرویس‌های Dns ultra، WireGuard، HOST و 2000 با انتخاب کشور، حجم و مدت اعتبار دلخواه.',
  contact_email: '',
  contact_phone: '',
  telegram: '',
  instagram: '',
  card_number: '',
  card_holder: '',
  bank_name: '',
  min_topup_toman: '10000',
  max_topup_toman: '50000000',
  wallet_enabled: '1',
  card_payment_enabled: '1',
  gateway_enabled: '0',
  gateway_name: '',
  gateway_merchant_id: '',
  gateway_docs: 'بدون درگاه آنلاین فعال. اتصال درگاه فقط پس از ورود API واقعی ارائه‌دهنده فعال می‌شود.',
  maintenance_mode: '0',
  announcement: '',
  delivery_note: 'پس از تأیید پرداخت، اطلاعات سرویس توسط تیم پشتیبانی ثبت و در همین پنل ارائه می‌شود.'
};

const BOOL_KEYS = ['wallet_enabled', 'card_payment_enabled', 'gateway_enabled', 'maintenance_mode'];
const INT_KEYS = ['min_topup_toman', 'max_topup_toman'];

export async function getSettings(ctx, { fresh = false } = {}) {
  if (!fresh) {
    const cached = await ctx.cache.getJson(KEYS.settings, null);
    if (cached) return cached;
  }
  const rows = await ctx.db.all(`SELECT key, value FROM settings`);
  const out = { ...DEFAULTS };
  for (const r of rows) out[r.key] = r.value;
  for (const k of BOOL_KEYS) out[k] = out[k] === '1' || out[k] === 'true';
  for (const k of INT_KEYS) out[k] = Number(out[k] || 0);
  out.store_name = out.store_name || DEFAULTS.store_name;
  await ctx.cache.setJson(KEYS.settings, out, 120);
  return out;
}

export async function setSettings(ctx, patch) {
  const entries = Object.entries(patch || {}).filter(([k]) => k in DEFAULTS);
  for (const [k, v] of entries) {
    const value = BOOL_KEYS.includes(k) ? (v ? '1' : '0') : String(v ?? '').slice(0, 2000);
    await ctx.db.run(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      [k, value]
    );
  }
  await ctx.cache.del(KEYS.settings);
  await ctx.cache.del(KEYS.homepage);
  return getSettings(ctx, { fresh: true });
}

/** Public-safe subset (no merchant ids / internal flags beyond what the UI needs). */
export function publicSettings(s) {
  return {
    store_name: s.store_name,
    store_tagline: s.store_tagline,
    store_description: s.store_description,
    contact_email: s.contact_email,
    contact_phone: s.contact_phone,
    telegram: s.telegram,
    instagram: s.instagram,
    card_number: s.card_number,
    card_holder: s.card_holder,
    bank_name: s.bank_name,
    min_topup_toman: s.min_topup_toman,
    max_topup_toman: s.max_topup_toman,
    wallet_enabled: !!s.wallet_enabled,
    card_payment_enabled: !!s.card_payment_enabled,
    gateway_enabled: !!s.gateway_enabled,
    gateway_name: s.gateway_name,
    gateway_docs: s.gateway_docs,
    announcement: s.announcement,
    delivery_note: s.delivery_note
  };
}

export { DEFAULTS as SETTINGS_DEFAULTS };
