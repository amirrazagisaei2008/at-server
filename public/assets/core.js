// AT server — storefront core: API client, state, router, shared helpers.
// Session lives in an HttpOnly cookie; the CSRF token is kept in memory only.

export const state = {
  user: null,
  csrf: null,
  isAdmin: false,
  wallet: 0,
  settings: null,
  catalog: { categories: [], countries: [], products: [], featured: [] },
  cart: { items: [], subtotal: 0, count: 0 },
  plan: {
    productId: null,
    countryId: null,
    volume: 50,
    days: 30,
    payMethod: 'wallet',
    promo: '',
    promoDiscount: 0
  },
  activeCat: 'all',
  orderFilter: 'all',
  orders: [],
  subscriptions: [],
  quoteTimer: null
};

/* ================= helpers ================= */

export const $ = (id) => document.getElementById(id);

export function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function faNum(n) {
  return Number(n || 0).toLocaleString('fa-IR');
}

export function enNum(n) {
  return Number(n || 0).toLocaleString('en-US');
}

export function fmtToman(n) {
  return `${enNum(n)} تومان`;
}

export function faDate(iso) {
  if (!iso) return '—';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleString('fa-IR', { dateStyle: 'medium', timeStyle: 'short' });
  } catch {
    return String(iso);
  }
}

export function daysLeft(iso) {
  if (!iso) return 0;
  const ms = new Date(iso).getTime() - Date.now();
  return Math.max(0, Math.ceil(ms / 86400000));
}

let toastTimer = null;
export function toast(msg, type = 'ok') {
  const box = $('toast-box');
  if (!box) return;
  const el = document.createElement('div');
  el.className = 'toast-item';
  if (type === 'err') el.style.borderColor = 'var(--red)';
  else if (type === 'warn') el.style.borderColor = 'var(--amber)';
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transform = 'translateY(-8px)';
    setTimeout(() => el.remove(), 300);
  }, 3200);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (box.innerHTML = ''), 4000);
}

export async function copyText(text, message = 'کپی شد') {
  try {
    await navigator.clipboard.writeText(text);
    toast(message);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      toast(message);
    } catch {
      toast('کپی ممکن نشد', 'err');
    }
    ta.remove();
  }
}

export function closeOverlay(id) {
  const el = $(id);
  if (el) el.style.display = 'none';
}

export function openOverlay(id) {
  const el = $(id);
  if (el) el.style.display = 'flex';
}

/* ================= API client ================= */

export class ApiError extends Error {
  constructor(message, code, status) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export async function api(path, { method = 'GET', body = undefined, raw = false } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (state.csrf && method !== 'GET') headers['x-csrf-token'] = state.csrf;

  let res;
  try {
    res = await fetch(path, {
      method,
      headers,
      credentials: 'same-origin',
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
  } catch {
    throw new ApiError('ارتباط با سرور برقرار نشد. اینترنت خود را بررسی کنید.', 'network', 0);
  }

  if (raw) return res;

  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }

  if (!res.ok) {
    const msg = data?.error?.message || `خطای ${res.status}`;
    const err = new ApiError(msg, data?.error?.code || 'error', res.status);
    err.extra = data?.error?.extra;
    throw err;
  }
  return data?.data ?? data;
}

/* ================= session ================= */

export async function loadSession() {
  try {
    const data = await api('/api/auth/session');
    state.user = data.user;
    state.csrf = data.csrf_token;
    state.wallet = data.wallet_balance || 0;
    state.isAdmin = !!data.is_admin;
  } catch {
    state.user = null;
    state.csrf = null;
    state.isAdmin = false;
  }
  updateHeader();
  return state.user;
}

export function requireLogin(then) {
  if (state.user) {
    then && then();
    return true;
  }
  toast('ابتدا وارد حساب خود شوید.', 'warn');
  switchView('auth');
  return false;
}

/* ================= header ================= */

export function updateHeader() {
  const wallet = $('header-wallet-val');
  if (wallet) wallet.textContent = `${enNum(state.wallet)} ت`;

  const badge = $('cart-count-badge');
  if (badge) {
    const n = state.cart?.count || 0;
    badge.textContent = String(n);
    badge.style.display = n > 0 ? 'flex' : 'none';
  }

  const authBtn = $('hdr-auth-btn');
  if (authBtn) {
    if (state.user) {
      authBtn.textContent = state.user.name || state.user.email.split('@')[0];
      authBtn.setAttribute('onclick', "switchView('account')");
    } else {
      authBtn.textContent = 'ورود / ثبت‌نام';
      authBtn.setAttribute('onclick', "switchView('auth')");
    }
  }
}

/* ================= router / views ================= */

const VIEWS = [
  'store', 'buy', 'subs', 'wallet', 'auth', 'orders', 'account'
];

let currentView = 'store';

export function switchView(view, opts = {}) {
  if (!VIEWS.includes(view)) view = 'store';
  currentView = view;

  document.querySelectorAll('.view-panel').forEach((p) => p.classList.remove('active'));
  const panel = $(`view-${view}`);
  if (panel) panel.classList.add('active');

  document.querySelectorAll('.nav-tab-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === view);
  });

  if (!opts.keepScroll) window.scrollTo({ top: 0, behavior: 'smooth' });

  if (view === 'store') renderStore();
  if (view === 'buy') renderBuyView();
  if (view === 'wallet') renderWalletView();
  if (view === 'subs') renderSubsView();
  if (view === 'orders') renderOrdersView();
  if (view === 'account') renderAccountView();
  if (view === 'auth') showAuthMode('login');

  if (location.hash.slice(1) !== view) {
    history.replaceState(null, '', `#${view}`);
  }
}

export function getCurrentView() {
  return currentView;
}

function routeFromHash() {
  const h = location.hash.replace(/^#/, '');
  if (h.startsWith('product/')) {
    const slug = decodeURIComponent(h.slice(8));
    openProduct(slug);
    return;
  }
  if (h.startsWith('order/')) {
    switchView('orders');
    setTimeout(() => openOrderDetail(Number(h.slice(6))), 60);
    return;
  }
  if (h.startsWith('reset')) {
    switchView('auth');
    showAuthMode('reset');
    return;
  }
  if (VIEWS.includes(h)) switchView(h, { keepScroll: true });
}

/* renderers injected by views modules */
export let renderStore = () => {};
export let renderBuyView = () => {};
export let renderWalletView = () => {};
export let renderSubsView = () => {};
export let renderOrdersView = () => {};
export let renderAccountView = () => {};
export let openProduct = () => {};
export let openOrderDetail = () => {};
export let showAuthMode = () => {};

export function bindRenderers(r) {
  Object.assign(renderers, r);
  renderStore = r.renderStore;
  renderBuyView = r.renderBuyView;
  renderWalletView = r.renderWalletView;
  renderSubsView = r.renderSubsView;
  renderOrdersView = r.renderOrdersView;
  renderAccountView = r.renderAccountView;
  openProduct = r.openProduct;
  openOrderDetail = r.openOrderDetail;
  showAuthMode = r.showAuthMode;
}

const renderers = {};

/* ================= boot ================= */

export async function boot() {
  await Promise.all([loadSession(), loadCatalog(), loadCart(), loadSettings()]);
  bindRenderersFromModules();
  routeFromHash();
  window.addEventListener('hashchange', routeFromHash);
  updateHeader();
}

let modules = null;
export function setModules(m) {
  modules = m;
}
function bindRenderersFromModules() {
  if (modules) bindRenderers(modules);
}

export async function loadCatalog() {
  try {
    const data = await api('/api/store/homepage');
    state.catalog = {
      categories: data.categories || [],
      countries: data.countries || [],
      products: data.products || [],
      featured: data.featured || []
    };
    state.settings = data.settings || null;
  } catch (e) {
    console.error('catalog load failed', e);
  }
}

export async function loadCart() {
  if (!state.user) {
    state.cart = { items: [], subtotal: 0, count: 0 };
    updateHeader();
    return;
  }
  try {
    const data = await api('/api/cart');
    state.cart = data.cart;
    updateHeader();
  } catch {
    /* ignore */
  }
}

export async function loadSettings() {
  try {
    const data = await api('/api/meta');
    state.settings = data.store;
    const tag = document.getElementById('footer-tagline');
    if (tag && data.store?.store_tagline) tag.textContent = data.store.store_tagline;
    const t = document.querySelector('title');
    if (t && data.store?.store_name) t.textContent = `${data.store.store_name} | فروشگاه سرور و VPN گیمینگ`;
  } catch {
    /* ignore */
  }
}

export function paymentMethods() {
  return state.settings || {};
}
