// AT server — storefront application logic.
// Every price, order and wallet figure comes from the API (server-side truth).

import {
  state, $, esc, faNum, enNum, fmtToman, faDate, daysLeft, toast, copyText,
  closeOverlay, openOverlay, api, ApiError, loadSession, updateHeader, switchView,
  loadCatalog, loadCart, boot, setModules, requireLogin, getCurrentView
} from './core.js';

/* ============================================================
   Shared UI helpers
   ============================================================ */

window.copyToClipboard = (t, m) => copyText(t, m || 'کپی شد');
window.closeOverlay = closeOverlay;
window.switchView = switchView;

function busy(btnId, on, label) {
  const b = $(btnId);
  if (!b) return;
  if (on) {
    b.dataset.old = b.textContent;
    b.disabled = true;
    b.style.opacity = '0.7';
    if (label) b.textContent = label;
  } else {
    b.disabled = false;
    b.style.opacity = '1';
    if (b.dataset.old) b.textContent = b.dataset.old;
  }
}

function errOf(e) {
  return e instanceof ApiError ? e.message : 'خطای ناشناخته رخ داد.';
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    if (!file) return reject(new Error('فایل انتخاب نشده'));
    if (file.size > 1_500_000) return reject(new Error('حجم تصویر نباید بیشتر از ۱.۵ مگابایت باشد'));
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result);
    fr.onerror = () => reject(new Error('خواندن فایل ممکن نشد'));
    fr.readAsDataURL(file);
  });
}

function statusBadge(o) {
  const map = {
    pending_payment: ['badge-amber', 'در انتظار پرداخت'],
    awaiting_review: ['badge-amber', 'در انتظار بررسی رسید'],
    paid: ['badge-cyan', 'پرداخت‌شده — در انتظار تحویل'],
    active: ['badge-green', 'فعال'],
    completed: ['badge-green', 'تکمیل‌شده'],
    rejected: ['badge-red', 'رد شده'],
    cancelled: ['badge-muted', 'لغو شده'],
    refunded: ['badge-muted', 'مسترد شده']
  };
  const [cls, txt] = map[o.status] || ['badge-muted', o.status];
  return `<span class="badge ${cls}">${txt}</span>`;
}

/* ============================================================
   Store view
   ============================================================ */

function renderCategoryPills() {
  const box = document.querySelector('#view-store .cat-scroll');
  if (!box) return;
  const cats = state.catalog.categories;
  const pill = (key, label, active) =>
    `<button type="button" class="cat-pill${active ? ' active' : ''}" data-cat="${esc(key)}" onclick="filterCategory('${esc(key)}')">${esc(label)}</button>`;
  box.innerHTML =
    pill('all', 'همه سرویس‌ها', state.activeCat === 'all') +
    cats.map((c) => pill(c.slug, c.name_fa, state.activeCat === c.slug)).join('');
}

function productCard(p) {
  const cat = state.catalog.categories.find((c) => c.id === p.category_id);
  const badge =
    p.stock_status === 'available'
      ? `<span class="ping-tag">موجود</span>`
      : `<span class="ping-tag" style="background:var(--red-bg); border-color:rgba(239,68,68,.4); color:var(--red)">ناموجود</span>`;
  const img = p.image
    ? `<div style="width:44px;height:44px;border-radius:12px;overflow:hidden;border:1px solid var(--border-light);flex-shrink:0;"><img src="${esc(p.image)}" alt="${esc(p.name_fa)}" style="width:100%;height:100%;object-fit:cover;" loading="lazy"></div>`
    : '';
  return `
    <article class="prod-card" data-cat="${esc(cat?.slug || '')}">
      <div class="prod-card-top">
        <div class="row" style="gap:10px; align-items:flex-start;">
          ${img}
          <div>
            <h3 class="prod-title">${esc(p.name_fa)}</h3>
            <div style="font-size:11px; color:var(--text-muted); margin-top:2px;">${esc(cat?.name_fa || '')}</div>
          </div>
        </div>
        ${badge}
      </div>
      <p class="prod-desc">${esc(p.description)}</p>
      <div class="prod-divider"></div>
      <div class="prod-bottom">
        <div class="prod-price-box">
          <span class="prod-price">${fmtToman(p.rate_per_gb)}</span>
          <span class="prod-unit">هر گیگابایت • ${faNum(p.min_volume)} تا ${faNum(p.max_volume)} گیگ • ${faNum(p.min_days)} تا ${faNum(p.max_days)} روز</span>
        </div>
        <div class="prod-actions">
          <button type="button" class="btn-dark" onclick="goConfigureService('${esc(p.slug)}')">جزئیات و خرید</button>
          <button type="button" class="btn-cyan" onclick="quickAddServiceToCart('${esc(p.slug)}')">افزودن سریع</button>
        </div>
      </div>
    </article>`;
}

export function renderStore() {
  renderCategoryPills();
  const list = $('featured-products-list');
  if (!list) return;
  let products = state.catalog.products.filter((p) => p.active && p.stock_status !== 'disabled');
  if (state.activeCat !== 'all') products = products.filter((p) => {
    const c = state.catalog.categories.find((x) => x.id === p.category_id);
    return c && c.slug === state.activeCat;
  });
  if (products.length === 0) {
    list.innerHTML = `<div class="empty-state"><div class="es-ico">🛒</div>محصولی در این دسته‌بندی وجود ندارد.</div>`;
    return;
  }
  list.innerHTML = products.map(productCard).join('');
}

window.filterCategory = (cat) => {
  state.activeCat = cat;
  renderStore();
};

/* ---------- country modal ---------- */

window.openCountryModal = () => {
  renderCountryModalList();
  openOverlay('country-modal');
  setTimeout(() => $('country-search-input')?.focus(), 60);
};

window.renderCountryModalList = () => {
  const box = $('country-modal-list');
  if (!box) return;
  const q = ($('country-search-input')?.value || '').trim().toLowerCase();
  const list = state.catalog.countries.filter(
    (c) => !q || c.name_fa.includes(q) || (c.name_en || '').toLowerCase().includes(q) || (c.note || '').includes(q)
  );
  if (list.length === 0) {
    box.innerHTML = `<div class="empty-state">کشوری با این عبارت پیدا نشد.</div>`;
    return;
  }
  box.innerHTML = list
    .map(
      (c) => `
      <button type="button" class="country-option-row${state.plan.countryId === c.id ? ' active' : ''}" onclick="chooseCountry(${c.id})">
        <span class="row" style="gap:9px;">
          <span style="font-size:20px;">${esc(c.flag || '🏳️')}</span>
          <span style="text-align:right;">
            <span style="display:block; font-size:13.5px; font-weight:800;">${esc(c.name_fa)}</span>
            <span style="display:block; font-size:11px; color:var(--text-secondary);">${esc(c.note || '')}</span>
          </span>
        </span>
        <span class="tag-btn cyan">انتخاب</span>
      </button>`
    )
    .join('');
};

window.chooseCountry = (id) => {
  state.plan.countryId = id;
  closeOverlay('country-modal');
  if (getCurrentView() !== 'buy') switchView('buy');
  else renderBuyView();
  scheduleQuote();
};

/* ============================================================
   Buy / configuration view
   ============================================================ */

function currentProduct() {
  return state.catalog.products.find((p) => p.id === state.plan.productId) || state.catalog.products[0] || null;
}

function currentCountry() {
  return state.catalog.countries.find((c) => c.id === state.plan.countryId) || state.catalog.countries[0] || null;
}

function productCountries(p) {
  if (!p) return state.catalog.countries;
  if (Array.isArray(p.country_ids) && p.country_ids.length) {
    return state.catalog.countries.filter((c) => p.country_ids.includes(c.id));
  }
  return state.catalog.countries;
}

export function openProduct(slug) {
  const p = state.catalog.products.find((x) => x.slug === slug);
  if (!p) {
    switchView('store');
    return;
  }
  state.plan.productId = p.id;
  state.plan.volume = Math.min(Math.max(state.plan.volume, p.min_volume), p.max_volume);
  state.plan.days = Math.min(Math.max(state.plan.days, p.min_days), p.max_days);
  const cs = productCountries(p);
  if (!cs.find((c) => c.id === state.plan.countryId)) state.plan.countryId = cs[0]?.id || null;
  switchView('buy');
}

window.goConfigureService = (slugOrId) => {
  const p =
    state.catalog.products.find((x) => x.slug === slugOrId) ||
    state.catalog.products.find((x) => x.id === Number(slugOrId));
  if (!p) return;
  openProduct(p.slug);
};

export function renderBuyView() {
  let p = currentProduct();
  if (!p) {
    $('service-selector-2x2').innerHTML = `<div class="empty-state">محصولی موجود نیست.</div>`;
    return;
  }
  if (!state.plan.productId) state.plan.productId = p.id;
  p = currentProduct();

  // service tiles
  const tiles = state.catalog.products
    .filter((x) => x.active)
    .map(
      (x) => `
      <button type="button" class="service-tile${x.id === p.id ? ' active' : ''}" onclick="selectPlanService(${x.id})">
        <span class="service-tile-name">${esc(x.name_fa)}</span>
        <span class="service-tile-rate">${fmtToman(x.rate_per_gb)} / گیگ</span>
      </button>`
    )
    .join('');
  $('service-selector-2x2').innerHTML = tiles;

  // summary
  $('cfg-srv-title').textContent = p.name_fa;
  $('cfg-srv-desc').textContent = p.description;
  $('cfg-srv-rate').textContent = fmtToman(p.rate_per_gb);
  $('cfg-srv-stock').textContent =
    p.stock_status === 'available' ? 'موجود' : p.stock_status === 'out_of_stock' ? 'ناموجود' : 'غیرفعال';
  $('cfg-srv-stock').style.color = p.stock_status === 'available' ? 'var(--green)' : 'var(--red)';
  $('cfg-srv-delivery').textContent = p.delivery_type === 'api' ? 'خودکار (API)' : 'پس از تأیید پرداخت';

  // country
  const cs = productCountries(p);
  if (!cs.find((c) => c.id === state.plan.countryId)) state.plan.countryId = cs[0]?.id || null;
  const country = currentCountry();
  if (country) {
    $('cfg-country-flag').textContent = country.flag || '🏳️';
    $('cfg-country-name').textContent = country.note ? `${country.name_fa} (${country.note})` : country.name_fa;
  }

  // volume / days bounds
  state.plan.volume = Math.min(Math.max(state.plan.volume, p.min_volume), p.max_volume);
  state.plan.days = Math.min(Math.max(state.plan.days, p.min_days), p.max_days);

  const vol = $('vol-slider'), volN = $('vol-number');
  vol.min = p.min_volume; vol.max = p.max_volume; vol.step = p.max_volume > 100 ? 5 : 1;
  vol.value = state.plan.volume;
  volN.min = p.min_volume; volN.max = p.max_volume; volN.value = state.plan.volume;
  $('cfg-vol-label').textContent = `${faNum(state.plan.volume)} گیگابایت`;

  const pills = $('vol-pills');
  const presets = [5, 20, 50, 100, 250, 500, 1000].filter((v) => v >= p.min_volume && v <= p.max_volume);
  pills.innerHTML = presets
    .map((v) => `<button type="button" class="q-pill${v === state.plan.volume ? ' active' : ''}" onclick="updateVolume(${v})">${faNum(v)} گیگ</button>`)
    .join('');

  const day = $('days-slider'), dayN = $('days-number');
  day.min = p.min_days; day.max = p.max_days; day.value = state.plan.days;
  dayN.min = p.min_days; dayN.max = p.max_days; dayN.value = state.plan.days;
  $('cfg-days-label').textContent = `${faNum(state.plan.days)} روزه`;

  const dayPresets = [7, 15, 30, 60, 90].filter((d) => d >= p.min_days && d <= p.max_days);
  $('days-pills').innerHTML = dayPresets
    .map((d) => `<button type="button" class="q-pill${d === state.plan.days ? ' active' : ''}" onclick="updateDays(${d})">${faNum(d)} روز</button>`)
    .join('');

  // payment methods availability
  const s = state.settings || {};
  const walletCard = document.querySelector('.pay-method-card[data-pm="wallet"]');
  const gatewayCard = document.querySelector('.pay-method-card[data-pm="gateway"]');
  const cardCard = document.querySelector('.pay-method-card[data-pm="card"]');
  if (walletCard) walletCard.style.opacity = s.wallet_enabled === false ? '0.45' : '1';
  if (gatewayCard) gatewayCard.style.opacity = s.gateway_enabled ? '1' : '0.55';
  if (cardCard) cardCard.style.opacity = s.card_payment_enabled === false ? '0.45' : '1';

  selectPayMethod(state.plan.payMethod, true);
  recalcCheckoutPrice();
}

window.selectPlanService = (id) => {
  state.plan.productId = id;
  const p = currentProduct();
  if (p) {
    state.plan.volume = Math.min(Math.max(state.plan.volume, p.min_volume), p.max_volume);
    state.plan.days = Math.min(Math.max(state.plan.days, p.min_days), p.max_days);
  }
  renderBuyView();
  scheduleQuote();
};

window.updateVolume = (val) => {
  const p = currentProduct();
  let v = Math.round(Number(val));
  if (!Number.isFinite(v)) return;
  if (p) v = Math.min(Math.max(v, p.min_volume), p.max_volume);
  state.plan.volume = v;
  if ($('vol-slider')) $('vol-slider').value = v;
  if ($('vol-number')) $('vol-number').value = v;
  const lbl = $('cfg-vol-label');
  if (lbl) lbl.textContent = `${faNum(v)} گیگابایت`;
  document.querySelectorAll('#vol-pills .q-pill').forEach((b) => b.classList.remove('active'));
  scheduleQuote();
};

window.updateDays = (val) => {
  const p = currentProduct();
  let d = Math.round(Number(val));
  if (!Number.isFinite(d)) return;
  if (p) d = Math.min(Math.max(d, p.min_days), p.max_days);
  state.plan.days = d;
  if ($('days-slider')) $('days-slider').value = d;
  if ($('days-number')) $('days-number').value = d;
  const lbl = $('cfg-days-label');
  if (lbl) lbl.textContent = `${faNum(d)} روزه`;
  document.querySelectorAll('#days-pills .q-pill').forEach((b) => b.classList.remove('active'));
  scheduleQuote();
};

window.selectPayMethod = (method, silent) => {
  if (method === 'gateway' && !state.settings?.gateway_enabled) {
    if (!silent) toast('درگاه پرداخت آنلاین هنوز فعال نیست.', 'warn');
    return;
  }
  if (method === 'wallet' && state.settings?.wallet_enabled === false) {
    if (!silent) toast('پرداخت از کیف پول غیرفعال است.', 'warn');
    return;
  }
  state.plan.payMethod = method;
  document.querySelectorAll('.pay-method-card').forEach((el) => {
    el.classList.toggle('active', el.dataset.pm === method);
  });
  const box = $('card-to-card-fields');
  if (box) box.style.display = method === 'card' ? 'block' : 'none';
  recalcCheckoutPrice();
};

/* ---------- server-side quote ---------- */

function scheduleQuote() {
  clearTimeout(state.quoteTimer);
  state.quoteTimer = setTimeout(refreshQuote, 260);
}

async function refreshQuote() {
  const p = currentProduct();
  const c = currentCountry();
  if (!p || !c) return;
  try {
    const q = await api('/api/store/quote', {
      method: 'POST',
      body: {
        product_id: p.id,
        country_id: c.id,
        volume: state.plan.volume,
        duration_days: state.plan.days,
        quantity: 1
      }
    });
    state.plan.lastQuote = q;
    const f = $('calc-formula-text');
    if (f) f.textContent = `${faNum(q.volume)} گیگ × ${fmtToman(q.rate_per_gb)}`;
    const m = $('calc-meta-text');
    if (m) m.textContent = `${faNum(q.duration_days)} روزه • ${q.country.name}`;
    applyDiscountToQuote();
  } catch (e) {
    state.plan.lastQuote = null;
    const f = $('calc-formula-text');
    if (f) f.textContent = '—';
    const m = $('calc-meta-text');
    if (m) m.textContent = errOf(e);
    const fin = $('calc-final-price');
    if (fin) fin.textContent = '—';
  }
}

async function applyDiscountToQuote() {
  const q = state.plan.lastQuote;
  if (!q) return;
  let discount = 0;
  const code = (state.plan.promo || '').trim();
  if (code) {
    try {
      const r = await api('/api/discounts/validate', { method: 'POST', body: { code, subtotal: q.line_total } });
      discount = r.discount || 0;
    } catch (e) {
      toast(errOf(e), 'err');
      state.plan.promo = '';
      discount = 0;
    }
  }
  state.plan.promoDiscount = discount;
  const line = $('calc-discount-line');
  if (line) line.style.display = discount > 0 ? 'flex' : 'none';
  if (discount > 0 && $('calc-discount-val')) $('calc-discount-val').textContent = `-${fmtToman(discount)}`;
  const fin = $('calc-final-price');
  if (fin) fin.textContent = fmtToman(Math.max(0, q.line_total - discount));
  const bal = $('checkout-wallet-bal');
  if (bal) bal.textContent = fmtToman(state.wallet);
  updateShortfall();
}

function recalcCheckoutPrice() {
  scheduleQuote();
}

function updateShortfall() {
  const alertBox = $('insufficient-wallet-alert');
  if (!alertBox) return;
  const total = currentTotal();
  if (state.plan.payMethod === 'wallet' && state.user && total > state.wallet) {
    alertBox.style.display = 'block';
    const t = $('wallet-shortfall-text');
    if (t) t.textContent = fmtToman(total - state.wallet);
  } else {
    alertBox.style.display = 'none';
  }
}

function currentTotal() {
  const q = state.plan.lastQuote;
  if (!q) return 0;
  return Math.max(0, q.line_total - (state.plan.promoDiscount || 0));
}

window.applyPromoCode = () => {
  state.plan.promo = ($('checkout-promo')?.value || '').trim();
  applyDiscountToQuote();
};

window.oneClickTopupShortfall = () => {
  if (!requireLogin()) return;
  const diff = Math.max(10000, currentTotal() - state.wallet);
  switchView('wallet');
  setTimeout(() => {
    const inp = $('custom-topup-input');
    if (inp) inp.value = String(diff);
    toast(`مبلغ ${fmtToman(diff)} را واریز کنید و رسید ثبت کنید.`, 'warn');
  }, 200);
};

/* ---------- add to cart / direct purchase ---------- */

function planPayload() {
  const p = currentProduct();
  const c = currentCountry();
  if (!p || !c) return null;
  return {
    product_id: p.id,
    country_id: c.id,
    volume: state.plan.volume,
    duration_days: state.plan.days,
    quantity: 1
  };
}

window.addCurrentPlanToCart = async () => {
  if (!requireLogin()) return;
  const payload = planPayload();
  if (!payload) return;
  try {
    const data = await api('/api/cart/items', { method: 'POST', body: payload });
    state.cart = data.cart;
    updateHeader();
    toast('به سبد خرید اضافه شد.');
    openCartModal();
  } catch (e) {
    toast(errOf(e), 'err');
  }
};

window.quickAddServiceToCart = async (slug) => {
  if (!requireLogin()) return;
  const p = state.catalog.products.find((x) => x.slug === slug);
  if (!p) return;
  const cs = productCountries(p);
  const countryId = cs.find((c) => c.id === state.plan.countryId)?.id || cs[0]?.id;
  const volume = Math.min(Math.max(state.plan.volume, p.min_volume), p.max_volume);
  const days = Math.min(Math.max(state.plan.days, p.min_days), p.max_days);
  try {
    const data = await api('/api/cart/items', {
      method: 'POST',
      body: { product_id: p.id, country_id: countryId, volume, duration_days: days, quantity: 1 }
    });
    state.cart = data.cart;
    updateHeader();
    toast(`${p.name_fa} به سبد اضافه شد.`);
  } catch (e) {
    toast(errOf(e), 'err');
  }
};

window.submitDirectPurchase = async () => {
  if (!requireLogin()) return;
  const payload = planPayload();
  if (!payload) return;
  const method = state.plan.payMethod;

  if (method === 'gateway' && !state.settings?.gateway_enabled) {
    toast('درگاه پرداخت آنلاین فعال نیست.', 'err');
    return;
  }

  const btnLabel = method === 'wallet' ? 'پرداخت از کیف پول…' : 'ثبت سفارش…';
  busy('submit-direct-btn', true, btnLabel);
  try {
    const body = {
      items: [payload],
      payment_method: method,
      discount_code: state.plan.promo || '',
      contact: ($('checkout-customer')?.value || '').trim(),
      customer_note: ''
    };
    if (method === 'card') {
      const tracking = ($('card-tracking-input')?.value || '').trim();
      body.customer_note = tracking ? `پیگیری: ${tracking}` : '';
    }
    const data = await api('/api/orders', { method: 'POST', body });
    const order = data.order;
    if (order.wallet) state.wallet = order.wallet.balance;
    await loadCart();
    updateHeader();
    if (method === 'card') {
      toast('سفارش ثبت شد. رسید واریزی را ارسال کنید تا بررسی شود.', 'ok');
      switchView('orders');
      setTimeout(() => openOrderDetail(order.id), 120);
    } else {
      toast('پرداخت انجام شد و سفارش ثبت شد. پس از تحویل، اشتراک فعال می‌شود.', 'ok');
      switchView('orders');
      setTimeout(() => openOrderDetail(order.id), 120);
    }
  } catch (e) {
    toast(errOf(e), 'err');
  } finally {
    busy('submit-direct-btn', false);
  }
};

/* ============================================================
   Cart modal
   ============================================================ */

window.openCartModal = () => {
  if (!requireLogin()) return;
  renderCartModal();
  openOverlay('cart-modal');
};

async function renderCartModal() {
  const box = $('cart-items-container');
  if (!box) return;
  try {
    const data = await api('/api/cart');
    state.cart = data.cart;
  } catch {
    /* keep last */
  }
  updateHeader();
  const items = state.cart.items || [];
  if (items.length === 0) {
    box.innerHTML = `<div class="empty-state"><div class="es-ico">🛒</div>سبد خرید شما خالی است.</div>`;
  } else {
    box.innerHTML = items
      .map((i) => {
        if (i.error) {
          return `<div class="list-card" style="border-color:rgba(239,68,68,.4);">
            <div class="row-between"><b>${esc(i.product_name)}</b><span class="badge badge-red">نامعتبر</span></div>
            <div style="font-size:11.5px;color:var(--red);margin-top:6px;">${esc(i.error)}</div>
            <button type="button" class="btn-danger btn-sm mt-10" onclick="removeCartItem(${i.id})">حذف</button>
          </div>`;
        }
        return `
        <div class="list-card" style="margin-bottom:10px;">
          <div class="row-between">
            <div>
              <div style="font-size:13.5px; font-weight:900;">${esc(i.product_name)}</div>
              <div style="font-size:11.5px; color:var(--text-secondary); margin-top:3px;">
                ${esc(i.country_flag || '')} ${esc(i.country_name)} • ${faNum(i.volume_gb)} گیگ • ${faNum(i.duration_days)} روز
              </div>
            </div>
            <div style="text-align:left;">
              <div style="font-size:13.5px; font-weight:900; color:var(--cyan);">${fmtToman(i.line_total)}</div>
              <button type="button" class="link-cyan" style="font-size:11px;" onclick="removeCartItem(${i.id})">حذف</button>
            </div>
          </div>
        </div>`;
      })
      .join('');
  }
  updateCartTotals();
}

function updateCartTotals() {
  const sub = (state.cart.items || []).filter((i) => !i.error).reduce((a, b) => a + b.line_total, 0);
  if ($('cart-subtotal-val')) $('cart-subtotal-val').textContent = fmtToman(sub);
}

window.removeCartItem = async (id) => {
  try {
    const data = await api(`/api/cart/items/${id}`, { method: 'DELETE' });
    state.cart = data.cart;
    updateHeader();
    renderCartModal();
    toast('حذف شد.');
  } catch (e) {
    toast(errOf(e), 'err');
  }
};

window.applyCartPromo = async () => {
  const code = ($('cart-promo-input')?.value || '').trim();
  if (!code) return;
  try {
    const sub = (state.cart.items || []).filter((i) => !i.error).reduce((a, b) => a + b.line_total, 0);
    const r = await api('/api/discounts/validate', { method: 'POST', body: { code, subtotal: sub } });
    state.cart.promo = r.code;
    state.cart.discount = r.discount;
    if ($('cart-disc-row')) $('cart-disc-row').style.display = r.discount > 0 ? 'flex' : 'none';
    if ($('cart-disc-val')) $('cart-disc-val').textContent = `-${fmtToman(r.discount)}`;
    if ($('cart-total-val')) $('cart-total-val').textContent = fmtToman(Math.max(0, sub - r.discount));
    toast(`کد ${r.code} اعمال شد.`);
  } catch (e) {
    toast(errOf(e), 'err');
  }
};

window.checkoutCart = async (method) => {
  if (!requireLogin()) return;
  if (method === 'gateway' && !state.settings?.gateway_enabled) {
    toast('درگاه پرداخت آنلاین فعال نیست.', 'err');
    return;
  }
  if ((state.cart.items || []).length === 0) {
    toast('سبد خرید خالی است.', 'warn');
    return;
  }
  try {
    let data;
    if (method === 'wallet') {
      data = await api('/api/cart/checkout', {
        method: 'POST',
        body: { discount_code: state.cart.promo || '', contact: '', customer_note: '' }
      });
    } else {
      const items = state.cart.items
        .filter((i) => !i.error)
        .map((i) => ({
          product_id: i.product_id,
          country_id: i.country_id,
          volume: i.volume_gb,
          duration_days: i.duration_days,
          quantity: i.quantity
        }));
      data = await api('/api/orders', {
        method: 'POST',
        body: {
          items,
          payment_method: method,
          discount_code: state.cart.promo || '',
          contact: '',
          customer_note: ''
        }
      });
      await api('/api/cart', { method: 'DELETE' });
    }
    state.cart = { items: [], subtotal: 0, count: 0 };
    if (data.order?.wallet) state.wallet = data.order.wallet.balance;
    await loadCart();
    updateHeader();
    closeOverlay('cart-modal');
    toast(method === 'wallet' ? 'پرداخت انجام شد و سفارش ثبت شد.' : 'سفارش ثبت شد. رسید واریزی را ارسال کنید.');
    switchView('orders');
    setTimeout(() => openOrderDetail(data.order.id), 120);
  } catch (e) {
    toast(errOf(e), 'err');
  }
};

/* ============================================================
   Wallet view
   ============================================================ */

export async function renderWalletView() {
  if (!requireLogin()) return;
  try {
    const data = await api('/api/user/wallet');
    state.wallet = data.balance;
    updateHeader();
    if ($('wallet-main-balance')) $('wallet-main-balance').textContent = fmtToman(data.balance);
    if ($('checkout-wallet-bal')) $('checkout-wallet-bal').textContent = fmtToman(data.balance);

    const txBox = $('wallet-transactions-list');
    if (txBox) {
      if (!data.transactions.length) {
        txBox.innerHTML = `<div class="empty-state"><div class="es-ico">🧾</div>هنوز تراکنشی ثبت نشده است.</div>`;
      } else {
        txBox.innerHTML = data.transactions
          .map(
            (t) => `
          <div class="list-row">
            <div>
              <div style="font-size:12.5px; font-weight:800;">${esc(t.description || t.type)}</div>
              <div style="font-size:11px; color:var(--text-muted); margin-top:2px;">${faDate(t.created_at)}${t.reference ? ' • ' + esc(t.reference) : ''}</div>
            </div>
            <div style="text-align:left;">
              <div style="font-size:13px; font-weight:900; color:${t.direction === 'credit' ? 'var(--green)' : 'var(--red)'};">
                ${t.direction === 'credit' ? '+' : '-'}${fmtToman(t.amount)}
              </div>
              <div style="font-size:10.5px; color:var(--text-muted);">مانده: ${fmtToman(t.balance_after)}</div>
            </div>
          </div>`
          )
          .join('');
      }
    }
    const txCount = $('tx-count-lbl');
    if (txCount) txCount.textContent = `${faNum(data.transactions.length)} تراکنش`;

    await renderMyReceipts();
  } catch (e) {
    toast(errOf(e), 'err');
  }
}

async function renderMyReceipts() {
  const box = $('my-receipts-list');
  if (!box) return;
  try {
    const data = await api('/api/user/receipts');
    const rows = data.receipts || [];
    if (!rows.length) {
      box.innerHTML = `<div class="empty-state"><div class="es-ico">🧾</div>رسیدی ثبت نکرده‌اید.</div>`;
      return;
    }
    const badge = (s) =>
      s === 'approved'
        ? '<span class="badge badge-green">تأیید شده</span>'
        : s === 'rejected'
          ? '<span class="badge badge-red">رد شده</span>'
          : '<span class="badge badge-amber">در انتظار بررسی</span>';
    box.innerHTML = rows
      .map(
        (r) => `
      <div class="order-hist-card">
        <div>
          <div style="font-size:13px; font-weight:900;">${esc(r.receipt_no)}</div>
          <div style="font-size:11.5px; color:var(--text-secondary); margin-top:3px;">
            ${fmtToman(r.amount)} • ${faDate(r.created_at)}${r.order_no ? ' • سفارش ' + esc(r.order_no) : ''}
          </div>
          ${r.admin_note ? `<div style="font-size:11px; color:var(--text-muted); margin-top:4px;">${esc(r.admin_note)}</div>` : ''}
        </div>
        <div class="row" style="gap:8px;">
          ${badge(r.status)}
          ${r.image ? `<button type="button" class="tag-btn cyan" onclick="viewReceiptImage('${esc(r.image)}')">مشاهده تصویر</button>` : ''}
        </div>
      </div>`
      )
      .join('');
  } catch {
    /* ignore */
  }
}

window.viewReceiptImage = (dataUrl) => {
  const w = window.open('', '_blank');
  if (w) {
    w.document.write(
      `<html dir="rtl"><head><title>رسید پرداخت</title></head><body style="margin:0;background:#111;display:flex;align-items:center;justify-content:center;min-height:100vh;"><img src="${dataUrl}" style="max-width:96vw;max-height:96vh;"></body></html>`
    );
    w.document.close();
  } else {
    toast('مرورگر پنجره جدید را مسدود کرد.', 'err');
  }
};

window.quickTopupAmount = (amt) => {
  const inp = $('custom-topup-input');
  if (inp) inp.value = String(amt);
  toast('مبلغ تنظیم شد؛ دکمه «شارژ کیف پول» را بزنید.', 'warn');
};

window.customTopupWallet = async () => {
  if (!requireLogin()) return;
  const amount = Number($('custom-topup-input')?.value || 0);
  if (!amount || amount < 1000) {
    toast('مبلغ را وارد کنید.', 'warn');
    return;
  }
  try {
    const data = await api('/api/user/wallet/topup', { method: 'POST', body: { amount } });
    toast(`درخواست شارژ ${fmtToman(amount)} ثبت شد. رسید واریزی را ارسال کنید.`);
    switchView('orders');
    setTimeout(() => openOrderDetail(data.id), 120);
  } catch (e) {
    toast(errOf(e), 'err');
  }
};

/* ============================================================
   Subscriptions view
   ============================================================ */

export async function renderSubsView() {
  if (!requireLogin()) return;
  const listBox = $('my-subscriptions-list');
  const histBox = $('order-history-list');
  try {
    const data = await api('/api/user/subscriptions');
    state.subscriptions = data.subscriptions || [];
    const active = state.subscriptions.filter((s) => s.is_active);
    if ($('subs-active-count')) $('subs-active-count').textContent = `${faNum(active.length)} سرویس فعال`;

    if (listBox) {
      if (!state.subscriptions.length) {
        listBox.innerHTML = `<div class="empty-state"><div class="es-ico">📡</div>هنوز اشتراکی ندارید. از فروشگاه سرویس بخرید.</div>`;
      } else {
        listBox.innerHTML = state.subscriptions.map(subCard).join('');
      }
    }

    const orders = await api('/api/user/orders');
    state.orders = orders.orders || [];
    if (histBox) {
      if (!state.orders.length) {
        histBox.innerHTML = `<div class="empty-state"><div class="es-ico">📦</div>سفارشی ثبت نکرده‌اید.</div>`;
      } else {
        histBox.innerHTML = state.orders.slice(0, 6).map(orderHistCard).join('');
      }
    }
  } catch (e) {
    toast(errOf(e), 'err');
  }
}

function subCard(s) {
  const progress = s.end_at ? Math.min(100, Math.max(0, (daysLeft(s.end_at) / Math.max(1, s.duration_days)) * 100)) : 0;
  const statusPill = s.is_active
    ? `<span class="green-pill">فعال • ${faNum(s.days_left)} روز باقی‌مانده</span>`
    : s.status === 'expired'
      ? `<span class="badge badge-red">منقضی شده</span>`
      : `<span class="badge badge-amber">${esc(s.status)}</span>`;
  return `
    <div class="sub-card">
      <div class="row-between">
        <div>
          <div style="font-size:15px; font-weight:900; direction:ltr; text-align:right;">${esc(s.product_name)}</div>
          <div style="font-size:11.5px; color:var(--text-secondary); margin-top:3px;">${esc(s.country_name || '')} • ${faNum(s.volume_gb)} گیگ • ${faNum(s.duration_days)} روز</div>
        </div>
        ${statusPill}
      </div>

      <div class="sub-info-box">
        <div><span class="stat-lbl">شروع</span><span class="stat-val">${s.start_at ? faDate(s.start_at) : '—'}</span></div>
        <div><span class="stat-lbl">پایان اعتبار</span><span class="stat-val">${s.end_at ? faDate(s.end_at) : '—'}</span></div>
        <div><span class="stat-lbl">باقی‌مانده</span><span class="stat-val">${faNum(s.days_left)} روز</span></div>
      </div>

      <div class="progress-line"><span style="width:${progress.toFixed(1)}%"></span></div>

      ${
        s.config_available
          ? `<div class="code-box mt-10">${esc(s.config_text || 'فایل کانفیگ آماده دانلود است.')}</div>`
          : `<div class="notice info mt-10">کانفیگ هنوز صادر نشده است؛ پس از تأیید پرداخت توسط تیم پشتیبانی در همین بخش قرار می‌گیرد.</div>`
      }

      <div class="sub-btn-row mt-10">
        ${
          s.config_text
            ? `<button type="button" class="sub-btn-outline cyan-border" onclick="copySubConfig(${s.id})">کپی کانفیگ</button>`
            : `<button type="button" class="sub-btn-outline" disabled style="opacity:.5">کپی کانفیگ</button>`
        }
        ${
          s.has_file
            ? `<button type="button" class="sub-btn-outline cyan-border" onclick="downloadSubFile(${s.id})">دانلود فایل</button>`
            : `<button type="button" class="sub-btn-outline" disabled style="opacity:.5">دانلود فایل</button>`
        }
      </div>

      <div class="sub-footer-links">
        <button type="button" class="link-cyan" onclick="renewSubscription(${s.id})">تمدید اشتراک</button>
        <button type="button" class="link-cyan" onclick="switchView('orders')">مشاهده سفارش مرتبط</button>
      </div>
    </div>`;
}

function orderHistCard(o) {
  return `
    <div class="order-hist-card">
      <div>
        <div style="font-size:13px; font-weight:900; direction:ltr; text-align:right;">${esc(o.order_no)}</div>
        <div style="font-size:11.5px; color:var(--text-secondary); margin-top:3px;">${fmtToman(o.total)} • ${faDate(o.created_at)}</div>
      </div>
      <div class="row" style="gap:8px;">
        ${statusBadge(o)}
        <button type="button" class="tag-btn cyan" onclick="openOrderDetail(${o.id})">جزئیات</button>
      </div>
    </div>`;
}

window.copySubConfig = async (id) => {
  try {
    const data = await api(`/api/user/subscriptions/${id}`);
    const txt = data.subscription.config_text;
    if (!txt) return toast('کانفیگی ثبت نشده است.', 'warn');
    copyText(txt, 'کانفیگ کپی شد');
  } catch (e) {
    toast(errOf(e), 'err');
  }
};

window.downloadSubFile = async (id) => {
  try {
    const data = await api(`/api/user/subscriptions/${id}`);
    const s = data.subscription;
    if (!s.config_file_data) return toast('فایلی موجود نیست.', 'warn');
    const a = document.createElement('a');
    a.href = s.config_file_data;
    a.download = s.config_file_name || `at-server-sub-${id}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } catch (e) {
    toast(errOf(e), 'err');
  }
};

window.renewSubscription = async (id) => {
  if (!requireLogin()) return;
  try {
    const data = await api(`/api/user/subscriptions/${id}/renew`, { method: 'POST', body: {} });
    if (data.order?.wallet) state.wallet = data.order.wallet.balance;
    updateHeader();
    toast(data.message || 'سفارش تمدید ثبت شد.');
    switchView('orders');
    setTimeout(() => openOrderDetail(data.order.id), 120);
  } catch (e) {
    toast(errOf(e), 'err');
  }
};

/* ============================================================
   Orders view (history, tracking, receipt, invoice)
   ============================================================ */

window.setOrderFilter = (f) => {
  state.orderFilter = f;
  document.querySelectorAll('[data-of]').forEach((b) => b.classList.toggle('active', b.dataset.of === f));
  paintOrders();
};

export async function renderOrdersView() {
  if (!requireLogin()) return;
  try {
    const data = await api('/api/user/orders');
    state.orders = data.orders || [];
    if ($('orders-count-pill')) $('orders-count-pill').textContent = `${faNum(state.orders.length)} سفارش`;
    paintOrders();
  } catch (e) {
    toast(errOf(e), 'err');
  }
}

function paintOrders() {
  const box = $('orders-list');
  if (!box) return;
  let list = state.orders;
  if (state.orderFilter !== 'all') list = list.filter((o) => o.status === state.orderFilter);
  if (!list.length) {
    box.innerHTML = `<div class="empty-state"><div class="es-ico">📦</div>سفارشی با این وضعیت ندارید.</div>`;
    return;
  }
  box.innerHTML = list.map(orderCard).join('');
}

function orderCard(o) {
  const items = (o.items || [])
    .map((i) => `${esc(i.product_name)} • ${faNum(i.volume_gb)} گیگ • ${faNum(i.duration_days)} روز`)
    .join(' / ');
  const canCancel = ['pending_payment', 'awaiting_review'].includes(o.status);
  const needsReceipt = ['pending_payment', 'awaiting_review'].includes(o.status) && o.payment_method === 'card';
  return `
    <div class="order-hist-card" style="align-items:flex-start; flex-direction:column; gap:10px;">
      <div class="row-between wrap" style="width:100%;">
        <div>
          <div class="row" style="gap:8px;">
            <span style="font-size:13.5px; font-weight:900; direction:ltr;">${esc(o.order_no)}</span>
            ${statusBadge(o)}
          </div>
          <div style="font-size:11.5px; color:var(--text-secondary); margin-top:4px;">
            ${fmtToman(o.total)} • ${faDate(o.created_at)} • ${o.payment_method === 'wallet' ? 'کیف پول' : o.payment_method === 'card' ? 'کارت به کارت' : 'درگاه'}
          </div>
          <div style="font-size:11.5px; color:var(--text-muted); margin-top:3px;">${items || '—'}</div>
          ${o.reject_reason ? `<div style="font-size:11px; color:var(--red); margin-top:4px;">دلیل: ${esc(o.reject_reason)}</div>` : ''}
        </div>
        <div class="row wrap" style="gap:8px;">
          <button type="button" class="tag-btn cyan" onclick="openOrderDetail(${o.id})">جزئیات و پیگیری</button>
          <button type="button" class="tag-btn green" onclick="openOfficialReceipt(${o.id})">فاکتور</button>
          ${needsReceipt ? `<button type="button" class="tag-btn amber" onclick="openOrderDetail(${o.id})">ارسال رسید</button>` : ''}
          ${canCancel ? `<button type="button" class="tag-btn red" onclick="cancelOrder(${o.id})">لغو</button>` : ''}
        </div>
      </div>
    </div>`;
}

window.cancelOrder = async (id) => {
  if (!confirm('سفارش لغو شود؟')) return;
  try {
    await api(`/api/user/orders/${id}/cancel`, { method: 'POST', body: {} });
    toast('سفارش لغو شد.');
    renderOrdersView();
  } catch (e) {
    toast(errOf(e), 'err');
  }
};

export async function openOrderDetail(id) {
  if (!requireLogin()) return;
  try {
    const data = await api(`/api/user/orders/${id}`);
    const o = data.order;
    const steps = [
      ['ثبت سفارش', true],
      ['پرداخت / بررسی رسید', ['paid', 'active', 'completed'].includes(o.status)],
      ['تحویل و فعال‌سازی', ['active', 'completed'].includes(o.status)]
    ];
    const needsReceipt = ['pending_payment', 'awaiting_review'].includes(o.status) && o.payment_method === 'card';

    openOverlay('invoice-modal');
    $('printable-receipt-area').innerHTML = `
      <div class="row-between" style="margin-bottom:12px;">
        <h3 style="font-size:16px; font-weight:900;">سفارش ${esc(o.order_no)}</h3>
        ${statusBadge(o)}
      </div>

      <div class="list-card">
        <div class="row wrap" style="gap:14px;">
          ${steps
            .map(
              ([label, done]) => `
            <div class="row" style="gap:6px; font-size:12px; color:${done ? 'var(--green)' : 'var(--text-muted)'};">
              <span style="width:16px;height:16px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;background:${done ? 'var(--green-bg)' : 'var(--bg-pill)'};border:1px solid ${done ? 'var(--green-border)' : 'var(--border-main)'};font-size:10px;">${done ? '✓' : '•'}</span>
              ${label}
            </div>`
            )
            .join('')}
        </div>

        <div class="receipt-meta-grid mt-10">
          <div><span class="stat-lbl">مبلغ کل</span><span class="stat-val" style="color:var(--cyan);">${fmtToman(o.total)}</span></div>
          <div><span class="stat-lbl">تخفیف</span><span class="stat-val">${o.discount_amount ? '-' + fmtToman(o.discount_amount) : '—'}${o.discount_code ? ' (' + esc(o.discount_code) + ')' : ''}</span></div>
          <div><span class="stat-lbl">روش پرداخت</span><span class="stat-val">${o.payment_method === 'wallet' ? 'کیف پول' : o.payment_method === 'card' ? 'کارت به کارت' : 'درگاه'}</span></div>
          <div><span class="stat-lbl">وضعیت پرداخت</span><span class="stat-val">${esc(o.payment_status_label)}</span></div>
        </div>

        <div class="mt-10">
          ${(o.items || [])
            .map(
              (i) => `
            <div class="list-row">
              <div>
                <div style="font-size:12.5px; font-weight:800;">${esc(i.product_name)}${i.country_name ? ' • ' + esc(i.country_name) : ''}</div>
                <div style="font-size:11px; color:var(--text-secondary);">${faNum(i.volume_gb)} گیگ × ${faNum(i.duration_days)} روز</div>
              </div>
              <div style="font-size:13px; font-weight:900;">${fmtToman(i.line_total)}</div>
            </div>`
            )
            .join('')}
        </div>

        ${
          o.reject_reason
            ? `<div class="notice danger mt-10">دلیل رد/لغو: ${esc(o.reject_reason)}</div>`
            : ''
        }
      </div>

      ${
        needsReceipt
          ? `<div class="list-card">
              <h4 style="font-size:13.5px; font-weight:900; margin-bottom:8px;">ارسال رسید واریزی</h4>
              <div style="font-size:11.5px; color:var(--text-secondary); margin-bottom:10px;">
                مبلغ <b style="color:var(--cyan);">${fmtToman(o.total)}</b> را به شماره کارت فروشگاه واریز کنید و تصویر رسید را همراه شماره پیگیری ارسال کنید.
                سفارش پس از تأیید مدیر فعال می‌شود.
              </div>
              <div class="field">
                <label for="rcpt-file">تصویر رسید (PNG/JPEG، حداکثر ۱.۵ مگابایت)</label>
                <input type="file" id="rcpt-file" accept="image/png,image/jpeg,image/webp" class="text-input" style="padding:8px;">
              </div>
              <div class="field">
                <label for="rcpt-tracking">شماره پیگیری</label>
                <input type="text" id="rcpt-tracking" class="text-input" dir="ltr" placeholder="123456789012">
              </div>
              <div class="row" style="gap:8px;">
                <button type="button" class="btn-cyan" id="rcpt-submit-btn" onclick="submitOrderReceipt(${o.id})">ارسال رسید</button>
                ${o.receipts?.length ? `<button type="button" class="btn-dark" onclick="viewOrderReceipts(${o.id})">مشاهده رسیدهای ارسال‌شده</button>` : ''}
              </div>
            </div>`
          : ''
      }

      ${
        o.receipts?.length
          ? `<div class="list-card">
              <h4 style="font-size:13.5px; font-weight:900; margin-bottom:8px;">رسیدهای این سفارش</h4>
              ${o.receipts
                .map(
                  (r) => `
                <div class="list-row">
                  <div>
                    <div style="font-size:12.5px; font-weight:800;">${esc(r.receipt_no)}</div>
                    <div style="font-size:11px; color:var(--text-secondary);">${fmtToman(r.amount)}${r.tracking_no ? ' • پیگیری ' + esc(r.tracking_no) : ''}${r.admin_note ? ' • ' + esc(r.admin_note) : ''}</div>
                  </div>
                  <span class="badge ${r.status === 'approved' ? 'badge-green' : r.status === 'rejected' ? 'badge-red' : 'badge-amber'}">
                    ${r.status === 'approved' ? 'تأیید شده' : r.status === 'rejected' ? 'رد شده' : 'در انتظار بررسی'}
                  </span>
                </div>`
                )
                .join('')}
            </div>`
          : ''
      }

      <div class="row wrap" style="gap:8px; margin-top:12px;">
        <button type="button" class="btn-cyan" onclick="openOfficialReceipt(${o.id})">مشاهده و چاپ فاکتور</button>
        <button type="button" class="btn-dark" onclick="closeOverlay('invoice-modal')">بستن</button>
      </div>`;
  } catch (e) {
    toast(errOf(e), 'err');
  }
}

window.viewOrderReceipts = async (id) => {
  try {
    const data = await api(`/api/user/orders/${id}`);
    const imgs = (data.order.receipts || []).filter((r) => r.image);
    if (!imgs.length) return toast('تصویری ثبت نشده است.', 'warn');
    viewReceiptImage(imgs[imgs.length - 1].image);
  } catch (e) {
    toast(errOf(e), 'err');
  }
};

window.submitOrderReceipt = async (id) => {
  const file = $('rcpt-file')?.files?.[0];
  const tracking = ($('rcpt-tracking')?.value || '').trim();
  if (!file && !tracking) return toast('تصویر رسید یا شماره پیگیری لازم است.', 'warn');
  busy('rcpt-submit-btn', true, 'در حال ارسال…');
  try {
    let image = '';
    if (file) image = await fileToDataUrl(file);
    const data = await api(`/api/user/orders/${id}/receipt`, {
      method: 'POST',
      body: { image, tracking_no: tracking }
    });
    toast(data.message || 'رسید ثبت شد.');
    openOrderDetail(id);
    renderOrdersView();
  } catch (e) {
    toast(errOf(e), 'err');
  } finally {
    busy('rcpt-submit-btn', false);
  }
};

window.openOfficialReceipt = async (id) => {
  if (!requireLogin()) return;
  try {
    const data = await api(`/api/user/orders/${id}/invoice`);
    const inv = data.invoice;
    openOverlay('invoice-modal');
    $('printable-receipt-area').innerHTML = invoiceHtml(inv);
  } catch (e) {
    toast(errOf(e), 'err');
  }
};

function invoiceHtml(inv) {
  const o = inv.order;
  return `
    <div class="invoice-sheet">
      <div class="invoice-meta">
        <div>
          <h1>${esc(inv.store.name)}</h1>
          <div>${esc(inv.store.store_tagline || 'فاکتور خرید')}</div>
        </div>
        <div style="text-align:left;">
          <div><b>شماره فاکتور:</b> ${esc(inv.number)}</div>
          <div><b>تاریخ:</b> ${faDate(inv.issued_at)}</div>
          <div><b>شماره سفارش:</b> ${esc(o.order_no)}</div>
        </div>
      </div>

      <div class="invoice-meta" style="margin-top:14px; padding-top:12px; border-top:1px solid #eee;">
        <div>
          <b>خریدار:</b> ${esc(inv.buyer.name || '—')}<br>
          <b>ایمیل:</b> ${esc(inv.buyer.email)}${inv.buyer.phone ? '<br><b>تلفن:</b> ' + esc(inv.buyer.phone) : ''}
        </div>
        <div style="text-align:left;">
          ${inv.store.card_number ? `<b>شماره کارت:</b> <span dir="ltr">${esc(inv.store.card_number)}</span><br>` : ''}
          ${inv.store.card_holder ? `<b>به نام:</b> ${esc(inv.store.card_holder)}<br>` : ''}
          ${inv.store.bank_name ? `<b>بانک:</b> ${esc(inv.store.bank_name)}<br>` : ''}
          ${inv.store.contact_email ? `<b>ارتباط:</b> ${esc(inv.store.contact_email)}` : ''}
        </div>
      </div>

      <table>
        <thead>
          <tr><th>#</th><th>شرح کالا / سرویس</th><th>حجم</th><th>مدت</th><th>تعداد</th><th>مبلغ</th></tr>
        </thead>
        <tbody>
          ${o.items
            .map(
              (i, idx) => `
            <tr>
              <td>${idx + 1}</td>
              <td>${esc(i.product_name)}${i.country_name ? '<br><small>' + esc(i.country_name) + '</small>' : ''}</td>
              <td>${faNum(i.volume_gb)} گیگ</td>
              <td>${faNum(i.duration_days)} روز</td>
              <td>${faNum(i.quantity)}</td>
              <td>${fmtToman(i.line_total)}</td>
            </tr>`
            )
            .join('')}
        </tbody>
      </table>

      <div style="margin-top:12px; font-size:13px;">
        <div class="calc-line"><span>جمع کل:</span><span>${fmtToman(o.subtotal)}</span></div>
        ${
          o.discount_amount
            ? `<div class="calc-line" style="color:#16a34a;"><span>تخفیف ${o.discount_code ? '(' + esc(o.discount_code) + ')' : ''}:</span><span>-${fmtToman(o.discount_amount)}</span></div>`
            : ''
        }
        <div class="invoice-total"><span>مبلغ قابل پرداخت:</span><span>${fmtToman(o.total)}</span></div>
      </div>

      <div class="invoice-meta" style="margin-top:14px; padding-top:10px; border-top:1px solid #eee;">
        <div>وضعیت: <b>${esc(o.status_label)}</b> — ${esc(o.payment_status_label)}</div>
        <div style="text-align:left;">روش پرداخت: <b>${o.payment_method === 'wallet' ? 'کیف پول' : o.payment_method === 'card' ? 'کارت به کارت' : 'درگاه آنلاین'}</b></div>
      </div>

      <div style="margin-top:18px; font-size:11px; color:#777; text-align:center;">
        این فاکتور به‌صورت الکترونیکی صادر شده است — ${esc(inv.store.store_name)}
      </div>
    </div>`;
}

/* ============================================================
   Account view
   ============================================================ */

export async function renderAccountView() {
  const guest = $('account-guest-box');
  const userBox = $('account-user-box');
  if (!state.user) {
    guest?.classList.remove('hidden');
    userBox?.classList.add('hidden');
    return;
  }
  guest?.classList.add('hidden');
  userBox?.classList.remove('hidden');

  try {
    const data = await api('/api/user/profile');
    if ($('acc-name')) $('acc-name').value = data.name || '';
    if ($('acc-email')) $('acc-email').value = data.email || '';
    if ($('acc-phone')) $('acc-phone').value = data.phone || '';
    if ($('account-role-pill')) {
      $('account-role-pill').textContent = data.role === 'admin' ? 'مدیر ارشد' : data.role === 'staff' ? 'اعضای تیم' : 'مشتری';
    }
    if ($('admin-access-hint')) {
      $('admin-access-hint').textContent =
        data.role === 'admin' || data.role === 'staff'
          ? 'شما به پنل مدیریت دسترسی دارید.'
          : 'این حساب دسترسی مدیریت ندارد.';
    }
  } catch (e) {
    toast(errOf(e), 'err');
  }
}

window.submitProfile = async (ev) => {
  ev.preventDefault();
  busy('acc-save-btn', true, 'در حال ذخیره…');
  try {
    await api('/api/user/profile', {
      method: 'PATCH',
      body: { name: $('acc-name').value, phone: $('acc-phone').value }
    });
    toast('اطلاعات حساب ذخیره شد.');
    await loadSession();
  } catch (e) {
    toast(errOf(e), 'err');
  } finally {
    busy('acc-save-btn', false);
  }
};

window.submitPasswordChange = async (ev) => {
  ev.preventDefault();
  busy('acc-pass-btn', true, 'در حال تغییر…');
  try {
    const data = await api('/api/user/password', {
      method: 'POST',
      body: { current_password: $('acc-cur-pass').value, new_password: $('acc-new-pass').value }
    });
    toast(data.message || 'رمز عبور تغییر کرد.');
    $('acc-cur-pass').value = '';
    $('acc-new-pass').value = '';
    await loadSession();
  } catch (e) {
    toast(errOf(e), 'err');
  } finally {
    busy('acc-pass-btn', false);
  }
};

window.logout = async () => {
  try {
    await api('/api/auth/logout', { method: 'POST', body: {} });
  } catch {
    /* ignore */
  }
  state.user = null;
  state.csrf = null;
  state.isAdmin = false;
  state.wallet = 0;
  await loadCart();
  updateHeader();
  toast('از حساب خود خارج شدید.');
  switchView('store');
};

/* ============================================================
   Auth view
   ============================================================ */

export function showAuthMode(mode) {
  const modes = ['login', 'register', 'recover', 'reset'];
  const m = modes.includes(mode) ? mode : 'login';
  modes.forEach((x) => $(`auth-${x}-box`)?.classList.toggle('hidden', x !== m));
  if (m === 'reset') {
    const token = new URLSearchParams(location.hash.split('?')[1] || '').get('token');
    if (token) state.resetToken = token;
  }
}
window.showAuthMode = showAuthMode;

window.submitLogin = async (ev) => {
  ev.preventDefault();
  busy('login-submit-btn', true, 'در حال ورود…');
  try {
    const data = await api('/api/auth/login', {
      method: 'POST',
      body: { email: $('login-email').value, password: $('login-pass').value }
    });
    state.user = data.user;
    state.csrf = data.csrf_token;
    state.wallet = data.wallet_balance || 0;
    state.isAdmin = !!data.is_admin;
    updateHeader();
    await Promise.all([loadCart()]);
    toast(`خوش آمدید ${data.user.name || data.user.email}`);
    switchView('store');
  } catch (e) {
    toast(errOf(e), 'err');
  } finally {
    busy('login-submit-btn', false);
  }
};

window.submitRegister = async (ev) => {
  ev.preventDefault();
  const p1 = $('reg-pass').value;
  const p2 = $('reg-pass2').value;
  if (p1 !== p2) return toast('رمز عبور و تکرار آن یکسان نیست.', 'err');
  busy('reg-submit-btn', true, 'در حال ثبت‌نام…');
  try {
    const data = await api('/api/auth/register', {
      method: 'POST',
      body: {
        name: $('reg-name').value,
        email: $('reg-email').value,
        phone: $('reg-phone').value,
        password: p1
      }
    });
    state.user = data.user;
    state.csrf = data.csrf_token;
    state.wallet = data.wallet_balance || 0;
    state.isAdmin = false;
    updateHeader();
    await loadCart();
    toast('حساب شما ساخته شد.');
    switchView('store');
  } catch (e) {
    toast(errOf(e), 'err');
  } finally {
    busy('reg-submit-btn', false);
  }
};

window.submitRecover = async (ev) => {
  ev.preventDefault();
  busy('rec-submit-btn', true, 'در حال ارسال…');
  try {
    const data = await api('/api/auth/recover', { method: 'POST', body: { email: $('rec-email').value } });
    toast(data.message || 'درخواست ارسال شد.');
    if (data.dev_reset_link) {
      console.info('Reset link (dev):', data.dev_reset_link);
      showAuthMode('reset');
      state.resetToken = data.dev_reset_link.split('token=')[1];
      toast('لینک بازیابی در حالت توسعه نمایش داده شد.', 'warn');
    } else if (data.note) {
      toast(data.note, 'warn');
    }
    showAuthMode('login');
  } catch (e) {
    toast(errOf(e), 'err');
  } finally {
    busy('rec-submit-btn', false);
  }
};

window.submitReset = async (ev) => {
  ev.preventDefault();
  const token = state.resetToken || new URLSearchParams(location.hash.split('?')[1] || '').get('token');
  if (!token) return toast('توکن بازیابی نامعتبر است.', 'err');
  busy('reset-submit-btn', true, 'در حال ثبت…');
  try {
    const data = await api('/api/auth/reset', { method: 'POST', body: { token, password: $('reset-pass').value } });
    toast(data.message || 'رمز عبور تغییر کرد.');
    showAuthMode('login');
  } catch (e) {
    toast(errOf(e), 'err');
  } finally {
    busy('reset-submit-btn', false);
  }
};

/* ============================================================
   Misc handlers required by the markup
   ============================================================ */

window.openOrderDetail = openOrderDetail;
window.renderStore = renderStore;

window.copyCardNumber = () => {
  const num = state.settings?.card_number;
  if (!num) return toast('شماره کارت هنوز توسط مدیر تنظیم نشده است.', 'warn');
  copyText(num, 'شماره کارت کپی شد');
};

function paintCardNumber() {
  const btn = $('card-number-btn');
  if (!btn) return;
  const num = state.settings?.card_number;
  if (num) {
    btn.textContent = num;
    btn.style.opacity = '1';
  } else {
    btn.textContent = 'در حال تنظیم توسط مدیر';
    btn.style.opacity = '0.7';
  }
}

/* ============================================================
   Boot
   ============================================================ */

setModules({
  renderStore,
  renderBuyView,
  renderWalletView,
  renderSubsView,
  renderOrdersView,
  renderAccountView,
  openProduct,
  openOrderDetail,
  showAuthMode
});

document.addEventListener('DOMContentLoaded', () => {});

boot().then(() => {
  paintCardNumber();
  // keep displayed card number in sync when settings load later
  const obs = new MutationObserver(() => paintCardNumber());
  const target = $('card-number-btn');
  if (target) obs.observe(target, { childList: true, characterData: true });
  renderStore();
  updateHeader();
});
