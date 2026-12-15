/* AT server — Admin panel (plain script, no build step).
   Every call requires a logged-in admin/staff session; the server enforces it. */
(function () {
  'use strict';

  var csrf = null;
  var me = null;
  var current = 'dashboard';
  var cache = { products: [], categories: [], countries: [], users: [] };

  /* ---------------- helpers ---------------- */
  function $(id) { return document.getElementById(id); }
  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function en(n) { return Number(n || 0).toLocaleString('en-US'); }
  function toman(n) { return en(n) + ' تومان'; }
  function faDate(iso) {
    if (!iso) return '—';
    try { return new Date(iso).toLocaleString('fa-IR', { dateStyle: 'medium', timeStyle: 'short' }); }
    catch (e) { return String(iso); }
  }
  var toastTimer = null;
  function toast(msg, type) {
    var box = $('toast-box');
    if (!box) return;
    box.innerHTML = '';
    var el = document.createElement('div');
    el.className = 'toast-item';
    if (type === 'err') el.style.borderColor = 'var(--red)';
    else if (type === 'warn') el.style.borderColor = 'var(--amber)';
    el.textContent = msg;
    box.appendChild(el);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { box.innerHTML = ''; }, 3600);
  }
  function busy(id, on, label) {
    var b = $(id);
    if (!b) return;
    if (on) { b.dataset.old = b.textContent; b.disabled = true; b.style.opacity = '.7'; if (label) b.textContent = label; }
    else { b.disabled = false; b.style.opacity = '1'; if (b.dataset.old) b.textContent = b.dataset.old; }
  }

  async function api(path, opts) {
    opts = opts || {};
    var headers = {};
    if (opts.body !== undefined) headers['content-type'] = 'application/json';
    if (csrf && opts.method && opts.method !== 'GET') headers['x-csrf-token'] = csrf;
    var res;
    try {
      res = await fetch(path, {
        method: opts.method || 'GET',
        headers: headers,
        credentials: 'same-origin',
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
      });
    } catch (e) {
      throw new Error('ارتباط با سرور برقرار نشد.');
    }
    var data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (!res.ok) throw new Error((data && data.error && data.error.message) || ('خطای ' + res.status));
    return data ? (data.data || data) : null;
  }

  function show(view) {
    ['admin-login-view', 'admin-bootstrap-view', 'admin-app'].forEach(function (v) {
      var el = $(v);
      if (el) el.style.display = v === view ? '' : 'none';
    });
  }

  function openModal(html) {
    $('adm-modal-box').innerHTML = html;
    $('adm-modal').style.display = 'flex';
  }
  window.admCloseModal = function () {
    $('adm-modal').style.display = 'none';
    $('adm-modal-box').innerHTML = '';
  };

  /* ---------------- auth ---------------- */
  window.adminLogin = async function (ev) {
    ev.preventDefault();
    busy('adm-login-btn', true, 'در حال ورود…');
    try {
      var data = await api('/api/auth/login-admin', {
        method: 'POST',
        body: { email: $('adm-email').value, password: $('adm-pass').value }
      });
      csrf = data.csrf_token;
      me = data.user;
      await enterPanel();
    } catch (e) {
      var err = $('adm-login-err');
      err.textContent = e.message;
      err.classList.remove('hidden');
    } finally {
      busy('adm-login-btn', false);
    }
    return false;
  };

  window.adminBootstrap = async function (ev) {
    ev.preventDefault();
    if ($('bs-pass').value !== $('bs-pass2').value) return toast('رمز عبور و تکرار آن یکسان نیست.', 'err');
    busy('bs-btn', true, 'در حال ساخت…');
    try {
      var data = await api('/api/admin/bootstrap', {
        method: 'POST',
        body: { name: $('bs-name').value, email: $('bs-email').value, password: $('bs-pass').value }
      });
      toast(data.message || 'حساب مدیر ساخته شد.');
      show('admin-login-view');
    } catch (e) {
      toast(e.message, 'err');
    } finally {
      busy('bs-btn', false);
    }
    return false;
  };

  window.adminLogout = async function () {
    try { await api('/api/auth/logout', { method: 'POST', body: {} }); } catch (e) { /* ignore */ }
    csrf = null; me = null;
    show('admin-login-view');
    toast('خارج شدید.');
  };

  async function enterPanel() {
    var s = await api('/api/auth/session');
    if (!s.user || !s.is_admin) { show('admin-login-view'); return; }
    csrf = s.csrf_token;
    me = s.user;
    show('admin-app');
    $('adm-who').textContent = (me.name || me.email) + ' — ' + (me.role === 'admin' ? 'مدیر ارشد' : 'ارائه‌دهنده خدمات');
    admGo(current);
  }

  /* ---------------- navigation ---------------- */
  window.admGo = function (panel) {
    current = panel;
    document.querySelectorAll('#adm-nav button').forEach(function (b) {
      b.classList.toggle('active', b.dataset.p === panel);
    });
    var fn = panels[panel];
    if (fn) fn();
    else $('adm-panel').innerHTML = '<div class="empty-state">بخش یافت نشد.</div>';
  };

  function reloadPanel() { admGo(current); }

  /* ============================================================
     PANELS
     ============================================================ */
  var panels = {};

  /* ---------------- dashboard ---------------- */
  panels.dashboard = async function () {
    $('adm-panel').innerHTML = '<div class="skeleton" style="width:60%"></div>';
    try {
      var d = await api('/api/admin/stats?days=30');
      var s = d.stats;
      var statusRows = (s.by_status || []).map(function (r) {
        return '<tr><td>' + esc(r.status) + '</td><td>' + en(r.count) + '</td><td>' + toman(r.amount) + '</td></tr>';
      }).join('');
      var productRows = (s.by_product || []).map(function (r) {
        return '<tr><td>' + esc(r.product_name) + '</td><td>' + en(r.count) + '</td><td>' + toman(r.amount) + '</td></tr>';
      }).join('');
      $('adm-panel').innerHTML =
        '<h2>داشبورد و آمار فروش (۳۰ روز اخیر)</h2>' +
        '<div class="sub">همه اعداد از دیتابیس D1 محاسبه می‌شوند. هیچ مقدار ساختگی نمایش داده نمی‌شود.</div>' +
        '<div class="stat-grid">' +
          statCard('درآمد تأییدشده', toman(s.revenue), 'green') +
          statCard('سفارش‌های پرداخت‌شده', en(s.paid_orders), '') +
          statCard('رسیدهای در انتظار', en(s.pending_receipts.count) + ' (' + toman(s.pending_receipts.amount) + ')', 'amber') +
          statCard('کاربران', en(s.users), '') +
          statCard('اشتراک‌های فعال', en(s.active_subscriptions), 'green') +
          statCard('موجودی کیف پول‌ها', toman(s.wallet_total_balance), '') +
          statCard('بدهی مالی به مشتریان', toman(s.wallet_total_balance), 'amber') +
          statCard('شاخص‌های زنده', 'ندارد', '') +
        '</div>' +
        (s.live_metrics == null ? '<div class="notice info">شاخص‌های زنده (پینگ/آپتایم) نمایش داده نمی‌شوند مگر منبع پایش واقعی به سیستم متصل شود.</div>' : '') +
        '<div class="grid-2">' +
          '<div class="table-wrap"><table class="data-table"><thead><tr><th>وضعیت</th><th>تعداد</th><th>مبلغ</th></tr></thead><tbody>' + (statusRows || '<tr><td colspan="3">موردی نیست</td></tr>') + '</tbody></table></div>' +
          '<div class="table-wrap"><table class="data-table"><thead><tr><th>محصول</th><th>تعداد</th><th>مبلغ</th></tr></thead><tbody>' + (productRows || '<tr><td colspan="3">موردی نیست</td></tr>') + '</tbody></table></div>' +
        '</div>' +
        '<div class="toolbar mt-16">' +
          '<button type="button" class="btn-dark btn-sm" onclick="admExport(\'orders\',\'csv\')">خروجی CSV سفارش‌ها</button>' +
          '<button type="button" class="btn-dark btn-sm" onclick="admExport(\'orders\',\'json\')">خروجی JSON سفارش‌ها</button>' +
          '<button type="button" class="btn-dark btn-sm" onclick="admExport(\'transactions\',\'csv\')">خروجی تراکنش‌ها</button>' +
        '</div>';
    } catch (e) {
      $('adm-panel').innerHTML = '<div class="notice danger">' + esc(e.message) + '</div>';
    }
  };

  function statCard(label, value, cls) {
    return '<div class="stat-card"><div class="st-label">' + esc(label) + '</div><div class="st-value ' + (cls || '') + '">' + esc(value) + '</div></div>';
  }

  window.admExport = function (entity, format) {
    var a = document.createElement('a');
    a.href = '/api/admin/export/' + entity + '?format=' + format;
    a.download = '';
    document.body.appendChild(a);
    a.click();
    a.remove();
    toast('در حال آماده‌سازی خروجی…');
  };

  /* ---------------- orders ---------------- */
  var orderState = { status: '', q: '' };

  panels.orders = async function () {
    $('adm-panel').innerHTML =
      '<h2>مدیریت سفارش‌ها</h2><div class="sub">تأیید پرداخت، تغییر وضعیت و تحویل سرویس</div>' +
      '<div class="toolbar">' +
        '<input type="text" class="text-input" id="ord-q" placeholder="جستجو: شماره سفارش، ایمیل…" value="' + esc(orderState.q) + '" oninput="ordSearch(this.value)">' +
        '<select class="select-input" id="ord-status" onchange="ordStatus(this.value)">' +
          opt('','همه وضعیت‌ها',orderState.status) + opt('pending_payment','در انتظار پرداخت',orderState.status) +
          opt('awaiting_review','در انتظار بررسی رسید',orderState.status) + opt('paid','پرداخت‌شده',orderState.status) +
          opt('active','فعال',orderState.status) + opt('completed','تکمیل‌شده',orderState.status) +
          opt('rejected','رد شده',orderState.status) + opt('cancelled','لغو شده',orderState.status) +
          opt('refunded','مسترد شده',orderState.status) +
        '</select>' +
      '</div><div id="ord-list"><div class="skeleton"></div></div>';
    await loadOrders();
  };

  function opt(v, l, cur) { return '<option value="' + v + '"' + (cur === v ? ' selected' : '') + '>' + l + '</option>'; }

  var ordTimer = null;
  window.ordSearch = function (v) {
    orderState.q = v;
    clearTimeout(ordTimer);
    ordTimer = setTimeout(loadOrders, 320);
  };
  window.ordStatus = function (v) { orderState.status = v; loadOrders(); };

  async function loadOrders() {
    try {
      var d = await api('/api/admin/orders?status=' + encodeURIComponent(orderState.status) + '&q=' + encodeURIComponent(orderState.q) + '&limit=200');
      var box = $('ord-list');
      if (!box) return;
      if (!d.items.length) { box.innerHTML = '<div class="empty-state">سفارشی یافت نشد.</div>'; return; }
      box.innerHTML = '<div class="table-wrap"><table class="data-table"><thead><tr>' +
        '<th>شماره</th><th>مشتری</th><th>مبلغ</th><th>پرداخت</th><th>وضعیت</th><th>تاریخ</th><th>عملیات</th>' +
        '</tr></thead><tbody>' +
        d.items.map(function (o) {
          return '<tr>' +
            '<td dir="ltr">' + esc(o.order_no) + '</td>' +
            '<td>' + esc(o.user_email) + (o.user_name ? '<br><small>' + esc(o.user_name) + '</small>' : '') + '</td>' +
            '<td>' + toman(o.total) + '</td>' +
            '<td>' + (o.payment_method === 'wallet' ? 'کیف پول' : o.payment_method === 'card' ? 'کارت به کارت' : 'درگاه') + '<br><small>' + esc(o.payment_status) + '</small></td>' +
            '<td>' + statusBadge(o.status) + '</td>' +
            '<td><small>' + faDate(o.created_at) + '</small></td>' +
            '<td><button type="button" class="tag-btn cyan" onclick="admOrderDetail(' + o.id + ')">جزئیات</button></td>' +
          '</tr>';
        }).join('') +
        '</tbody></table></div><div class="sub mt-10">مجموع: ' + en(d.total) + ' سفارش</div>';
    } catch (e) {
      toast(e.message, 'err');
    }
  }

  function statusBadge(st) {
    var m = {
      pending_payment: ['badge-amber', 'در انتظار پرداخت'],
      awaiting_review: ['badge-amber', 'در انتظار بررسی'],
      paid: ['badge-cyan', 'پرداخت‌شده'],
      active: ['badge-green', 'فعال'],
      completed: ['badge-green', 'تکمیل'],
      rejected: ['badge-red', 'رد شده'],
      cancelled: ['badge-muted', 'لغو'],
      refunded: ['badge-muted', 'مسترد']
    };
    var x = m[st] || ['badge-muted', st];
    return '<span class="badge ' + x[0] + '">' + x[1] + '</span>';
  }

  window.admOrderDetail = async function (id) {
    try {
      var d = await api('/api/admin/orders/' + id);
      var o = d.order;
      var receiptHtml = (d.receipts || []).map(function (r) {
        return '<div class="list-row">' +
          '<div><b>' + esc(r.receipt_no) + '</b><br><small>' + toman(r.amount) + (r.tracking_no ? ' • پیگیری ' + esc(r.tracking_no) : '') + (r.admin_note ? ' • ' + esc(r.admin_note) : '') + '</small></div>' +
          '<div class="row" style="gap:6px;">' +
            '<span class="badge ' + (r.status === 'approved' ? 'badge-green' : r.status === 'rejected' ? 'badge-red' : 'badge-amber') + '">' + (r.status === 'approved' ? 'تأیید' : r.status === 'rejected' ? 'رد' : 'در انتظار') + '</span>' +
            (r.image ? '<button type="button" class="tag-btn cyan" onclick="admViewImg(\'' + esc(r.image) + '\')">تصویر</button>' : '') +
            (r.status === 'pending' ? '<button type="button" class="tag-btn green" onclick="admApproveReceipt(' + r.id + ')">تأیید</button>' : '') +
            (r.status === 'pending' ? '<button type="button" class="tag-btn red" onclick="admRejectReceipt(' + r.id + ')">رد</button>' : '') +
          '</div></div>';
      }).join('');

      var subs = (d.subscriptions || []).map(function (s) {
        return '<div class="list-row"><div><b>' + esc(s.product_name) + '</b><br><small>' + esc(s.country_name) + ' • ' + s.volume_gb + ' گیگ • ' + s.duration_days + ' روز</small></div>' + statusBadge(s.status === 'active' ? 'active' : s.status) + '</div>';
      }).join('');

      openModal(
        '<h3>سفارش ' + esc(o.order_no) + '</h3>' +
        '<div class="row wrap" style="gap:8px; margin-bottom:10px;">' + statusBadge(o.status) +
          '<span class="badge badge-muted">' + esc(o.payment_status) + '</span>' +
          '<span class="badge badge-cyan">' + toman(o.total) + '</span></div>' +
        '<div class="receipt-meta-grid">' +
          '<div><span class="stat-lbl">مشتری</span><span class="stat-val">' + esc(d.user ? d.user.email : '—') + '</span></div>' +
          '<div><span class="stat-lbl">روش پرداخت</span><span class="stat-val">' + esc(o.payment_method) + '</span></div>' +
          '<div><span class="stat-lbl">تخفیف</span><span class="stat-val">' + (o.discount_amount ? toman(o.discount_amount) + ' (' + esc(o.discount_code) + ')' : '—') + '</span></div>' +
          '<div><span class="stat-lbl">ایجاد</span><span class="stat-val">' + faDate(o.created_at) + '</span></div>' +
        '</div>' +
        '<div class="table-wrap mt-10"><table class="data-table"><thead><tr><th>کالا</th><th>حجم</th><th>مدت</th><th>مبلغ</th></tr></thead><tbody>' +
        o.items.map(function (i) {
          return '<tr><td>' + esc(i.product_name) + (i.country_name ? ' • ' + esc(i.country_name) : '') + '</td><td>' + i.volume_gb + ' گیگ</td><td>' + i.duration_days + ' روز</td><td>' + toman(i.line_total) + '</td></tr>';
        }).join('') + '</tbody></table></div>' +
        (o.reject_reason ? '<div class="notice danger mt-10">دلیل: ' + esc(o.reject_reason) + '</div>' : '') +
        (receiptHtml ? '<h3 class="mt-16">رسیدهای این سفارش</h3>' + receiptHtml : '') +
        (subs ? '<h3 class="mt-16">اشتراک‌های مرتبط</h3>' + subs : '') +

        '<h3 class="mt-16">تغییر وضعیت سفارش</h3>' +
        '<div class="toolbar">' +
          '<select class="select-input" id="ord-new-status">' +
            ['pending_payment','awaiting_review','paid','active','completed','rejected','cancelled','refunded'].map(function (s) {
              return opt(s, s, o.status);
            }).join('') +
          '</select>' +
          '<input type="text" class="text-input" id="ord-reason" placeholder="دلیل (برای رد/لغو)">' +
          '<button type="button" class="btn-dark" onclick="admSetOrderStatus(' + o.id + ')">ثبت وضعیت</button>' +
        '</div>' +

        '<h3 class="mt-16">تحویل سرویس به مشتری</h3>' +
        '<div class="sub">پس از تأیید پرداخت، کانفیگ یا فایل را ثبت کنید تا اشتراک مشتری فعال شود.</div>' +
        '<div class="field"><label>متن کانفیگ</label><textarea class="text-input" id="dv-config" placeholder="متن کانفیگ یا لینک اتصال…">' + esc(o.items && o.items[0] ? '' : '') + '</textarea></div>' +
        '<div class="field"><label>فایل کانفیگ (اختیاری، متنی تا ۶۴KB)</label><input type="file" id="dv-file" class="text-input" style="padding:8px;" accept=".txt,.conf,.ini,.json,text/plain"></div>' +
        '<button type="button" class="btn-cyan" id="dv-btn" onclick="admDeliver(' + o.id + ')">ثبت تحویل و فعال‌سازی</button>' +

        '<div class="row" style="gap:8px; margin-top:16px; justify-content:flex-end;">' +
          '<button type="button" class="btn-dark" onclick="admCloseModal()">بستن</button>' +
        '</div>'
      );
    } catch (e) {
      toast(e.message, 'err');
    }
  };

  window.admViewImg = function (src) {
    var w = window.open('', '_blank');
    if (!w) return toast('مرورگر پنجره جدید را مسدود کرد.', 'err');
    w.document.write('<html><body style="margin:0;background:#111;display:flex;align-items:center;justify-content:center;min-height:100vh;"><img src="' + src + '" style="max-width:96vw;max-height:96vh;"></body></html>');
    w.document.close();
  };

  window.admSetOrderStatus = async function (id) {
    try {
      await api('/api/admin/orders/' + id + '/status', {
        method: 'PATCH',
        body: { status: $('ord-new-status').value, reason: $('ord-reason').value }
      });
      toast('وضعیت سفارش به‌روزرسانی شد.');
      admCloseModal();
      loadOrders();
    } catch (e) { toast(e.message, 'err'); }
  };

  window.admDeliver = async function (id) {
    busy('dv-btn', true, 'در حال ثبت…');
    try {
      var body = { config_text: $('dv-config').value };
      var file = $('dv-file').files[0];
      if (file) {
        if (file.size > 64 * 1024) throw new Error('حجم فایل نباید بیشتر از ۶۴ کیلوبایت باشد.');
        body.config_file_data = await readTextFile(file);
        body.config_file_name = file.name;
      }
      await api('/api/admin/orders/' + id + '/deliver', { method: 'POST', body: body });
      toast('تحویل ثبت شد و اشتراک فعال شد.');
      admCloseModal();
      loadOrders();
    } catch (e) {
      toast(e.message, 'err');
    } finally {
      busy('dv-btn', false);
    }
  };

  function readTextFile(file) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () { resolve(fr.result); };
      fr.onerror = function () { reject(new Error('خواندن فایل ممکن نشد')); };
      fr.readAsDataURL(file);
    });
  }

  /* ---------------- receipts ---------------- */
  var rcptState = { status: 'pending', q: '' };
  panels.receipts = async function () {
    $('adm-panel').innerHTML =
      '<h2>مدیریت رسیدهای واریزی</h2><div class="sub">تأیید یا رد رسیدهای کارت به کارت و شارژ کیف پول</div>' +
      '<div class="toolbar">' +
        '<input type="text" class="text-input" id="rc-q" placeholder="جستجو: کد رسید، پیگیری، ایمیل…" value="' + esc(rcptState.q) + '" oninput="rcSearch(this.value)">' +
        '<select class="select-input" onchange="rcStatus(this.value)">' +
          opt('pending','در انتظار',rcptState.status) + opt('approved','تأیید شده',rcptState.status) +
          opt('rejected','رد شده',rcptState.status) + opt('','همه',rcptState.status) +
        '</select>' +
      '</div><div id="rc-list"><div class="skeleton"></div></div>';
    await loadReceipts();
  };
  var rcTimer = null;
  window.rcSearch = function (v) { rcptState.q = v; clearTimeout(rcTimer); rcTimer = setTimeout(loadReceipts, 320); };
  window.rcStatus = function (v) { rcptState.status = v; loadReceipts(); };

  async function loadReceipts() {
    try {
      var d = await api('/api/admin/receipts?status=' + encodeURIComponent(rcptState.status) + '&q=' + encodeURIComponent(rcptState.q) + '&limit=200');
      var box = $('rc-list');
      if (!box) return;
      if (!d.receipts.length) { box.innerHTML = '<div class="empty-state">رسیدی یافت نشد.</div>'; return; }
      box.innerHTML =
        '<div class="notice">رسیدهای در انتظار: ' + en(d.pending_count) + ' — مجموع ' + toman(d.pending_amount) + '</div>' +
        d.receipts.map(function (r) {
          return '<div class="admin-receipt-card">' +
            '<div class="row-between wrap">' +
              '<div>' +
                '<div class="row" style="gap:8px;"><b dir="ltr">' + esc(r.receipt_no) + '</b>' +
                '<span class="badge ' + (r.status === 'approved' ? 'badge-green' : r.status === 'rejected' ? 'badge-red' : 'badge-amber') + '">' +
                (r.status === 'approved' ? 'تأیید شده' : r.status === 'rejected' ? 'رد شده' : 'در انتظار بررسی') + '</span></div>' +
                '<div style="font-size:12px; color:var(--text-secondary); margin-top:4px;">' +
                  toman(r.amount) + ' • ' + esc(r.user_email) + (r.order_no ? ' • سفارش ' + esc(r.order_no) : '') +
                  (r.customer_note ? ' • ' + esc(r.customer_note) : '') +
                '</div>' +
                '<div style="font-size:11.5px; color:var(--text-muted); margin-top:3px;">' +
                  'پیگیری: ' + (esc(r.tracking_no) || '—') + ' • ' + faDate(r.created_at) + '</div>' +
                (r.admin_note ? '<div style="font-size:11.5px; color:var(--amber); margin-top:3px;">یادداشت: ' + esc(r.admin_note) + '</div>' : '') +
              '</div>' +
              '<div class="row wrap" style="gap:8px;">' +
                (r.image ? '<button type="button" class="tag-btn cyan" onclick="admViewImg(\'' + esc(r.image) + '\')">مشاهده تصویر</button>' : '<span class="tag-btn">بدون تصویر</span>') +
                (r.status === 'pending' ? '<button type="button" class="tag-btn green" onclick="admApproveReceipt(' + r.id + ')">تأیید پرداخت</button>' : '') +
                (r.status === 'pending' ? '<button type="button" class="tag-btn red" onclick="admRejectReceipt(' + r.id + ')">رد پرداخت</button>' : '') +
              '</div>' +
            '</div></div>';
        }).join('');
    } catch (e) { toast(e.message, 'err'); }
  }

  window.admApproveReceipt = async function (id) {
    if (!confirm('این رسید تأیید شود؟ مبلغ به حساب مشتری منظور می‌شود.')) return;
    try {
      await api('/api/admin/receipts/' + id + '/approve', { method: 'POST', body: { note: '' } });
      toast('رسید تأیید شد.');
      admCloseModal();
      reloadPanel();
    } catch (e) { toast(e.message, 'err'); }
  };

  window.admRejectReceipt = async function (id) {
    var reason = prompt('دلیل رد پرداخت را بنویسید (الزامی):');
    if (!reason || !reason.trim()) return toast('دلیل رد الزامی است.', 'warn');
    try {
      await api('/api/admin/receipts/' + id + '/reject', { method: 'POST', body: { reason: reason.trim() } });
      toast('رسید رد شد.');
      admCloseModal();
      reloadPanel();
    } catch (e) { toast(e.message, 'err'); }
  };

  /* ---------------- products ---------------- */
  panels.products = async function () {
    $('adm-panel').innerHTML = '<div class="skeleton"></div>';
    try {
      var d = await api('/api/admin/products');
      cache.products = d.products;
      var cat = await api('/api/admin/categories');
      cache.categories = cat.categories;
      var ctry = await api('/api/admin/countries');
      cache.countries = ctry.countries;
      paintProducts();
    } catch (e) {
      $('adm-panel').innerHTML = '<div class="notice danger">' + esc(e.message) + '</div>';
    }
  };

  function paintProducts() {
    $('adm-panel').innerHTML =
      '<div class="row-between wrap"><div><h2>مدیریت محصولات</h2><div class="sub">قیمت هر گیگابایت، محدوده حجم و مدت، کشورها و وضعیت</div></div>' +
      '<button type="button" class="btn-cyan" onclick="admProductForm(null)">+ محصول جدید</button></div>' +
      '<div class="table-wrap"><table class="data-table"><thead><tr>' +
      '<th>نام</th><th>دسته</th><th>هر گیگ</th><th>حجم</th><th>مدت</th><th>وضعیت</th><th>ترتیب</th><th>عملیات</th>' +
      '</tr></thead><tbody>' +
      cache.products.map(function (p) {
        var c = cache.categories.find(function (x) { return x.id === p.category_id; });
        return '<tr>' +
          '<td><b>' + esc(p.name_fa) + '</b><br><small dir="ltr">' + esc(p.slug) + '</small></td>' +
          '<td>' + esc(c ? c.name_fa : '—') + '</td>' +
          '<td>' + toman(p.rate_per_gb) + '</td>' +
          '<td>' + p.min_volume + '–' + p.max_volume + '</td>' +
          '<td>' + p.min_days + '–' + p.max_days + ' روز</td>' +
          '<td>' + (p.active ? (p.stock_status === 'available' ? '<span class="badge badge-green">فعال</span>' : '<span class="badge badge-amber">' + esc(p.stock_status) + '</span>') : '<span class="badge badge-red">غیرفعال</span>') + '</td>' +
          '<td>' + p.sort_order + '</td>' +
          '<td><div class="row" style="gap:6px;">' +
            '<button type="button" class="tag-btn cyan" onclick="admProductForm(' + p.id + ')">ویرایش</button>' +
            '<button type="button" class="tag-btn red" onclick="admDeleteProduct(' + p.id + ')">حذف</button>' +
          '</div></td></tr>';
      }).join('') +
      '</tbody></table></div>';
  }

  window.admProductForm = function (id) {
    var p = id ? cache.products.find(function (x) { return x.id === id; }) : null;
    var catOpts = cache.categories.map(function (c) {
      return '<option value="' + c.id + '"' + (p && p.category_id === c.id ? ' selected' : '') + '>' + esc(c.name_fa) + '</option>';
    }).join('');
    var countryChips = cache.countries.map(function (c) {
      var on = p ? (!p.country_ids || p.country_ids.length === 0 || p.country_ids.indexOf(c.id) >= 0) : true;
      return '<span class="chip' + (on ? ' on' : '') + '" data-cid="' + c.id + '" onclick="this.classList.toggle(\'on\')">' + esc(c.flag || '') + ' ' + esc(c.name_fa) + '</span>';
    }).join('');

    openModal(
      '<h3>' + (p ? 'ویرایش محصول' : 'محصول جدید') + '</h3>' +
      '<div class="grid-2">' +
        '<div class="field"><label>نام فارسی *</label><input type="text" class="text-input" id="pf-name" value="' + esc(p ? p.name_fa : '') + '" required></div>' +
        '<div class="field"><label>اسلاگ (انگلیسی) *</label><input type="text" class="text-input" dir="ltr" id="pf-slug" value="' + esc(p ? p.slug : '') + '" placeholder="dns-ultra"></div>' +
        '<div class="field"><label>نام انگلیسی</label><input type="text" class="text-input" dir="ltr" id="pf-name-en" value="' + esc(p ? p.name_en : '') + '"></div>' +
        '<div class="field"><label>دسته‌بندی</label><select class="select-input" id="pf-cat"><option value="">بدون دسته</option>' + catOpts + '</select></div>' +
        '<div class="field"><label>قیمت هر گیگابایت (تومان) *</label><input type="number" class="text-input" id="pf-rate" min="0" value="' + (p ? p.rate_per_gb : 0) + '"></div>' +
        '<div class="field"><label>ترتیب نمایش</label><input type="number" class="text-input" id="pf-sort" value="' + (p ? p.sort_order : 0) + '"></div>' +
        '<div class="field"><label>حداقل حجم (گیگ)</label><input type="number" class="text-input" id="pf-minv" min="1" value="' + (p ? p.min_volume : 5) + '"></div>' +
        '<div class="field"><label>حداکثر حجم (گیگ)</label><input type="number" class="text-input" id="pf-maxv" min="1" value="' + (p ? p.max_volume : 1000) + '"></div>' +
        '<div class="field"><label>حداقل روز</label><input type="number" class="text-input" id="pf-mind" min="1" value="' + (p ? p.min_days : 1) + '"></div>' +
        '<div class="field"><label>حداکثر روز</label><input type="number" class="text-input" id="pf-maxd" min="1" value="' + (p ? p.max_days : 90) + '"></div>' +
        '<div class="field"><label>مدت پیش‌فرض (روز)</label><input type="number" class="text-input" id="pf-durd" min="1" value="' + (p ? p.duration_days : 30) + '"></div>' +
        '<div class="field"><label>وضعیت موجودی</label><select class="select-input" id="pf-stock">' +
          opt('available','موجود',p ? p.stock_status : 'available') + opt('out_of_stock','ناموجود',p ? p.stock_status : 'available') + opt('disabled','غیرفعال',p ? p.stock_status : 'available') +
        '</select></div>' +
        '<div class="field"><label>نحوه تحویل</label><select class="select-input" id="pf-delivery">' +
          opt('manual','دستی (پس از تأیید مدیر)',p ? p.delivery_type : 'manual') + opt('api','خودکار (API واقعی)',p ? p.delivery_type : 'manual') +
        '</select></div>' +
        '<div class="field"><label>ویژه (نمایش در صفحه اصلی)</label><select class="select-input" id="pf-featured">' +
          opt('1','بله',p && p.is_featured ? '1' : '0') + opt('0','خیر',p && p.is_featured ? '1' : '0') + '</select></div>' +
        '<div class="field"><label>فعال</label><select class="select-input" id="pf-active">' +
          opt('1','فعال',p && p.active ? '1' : '0') + opt('0','غیرفعال',p && p.active ? '1' : '0') + '</select></div>' +
      '</div>' +
      '<div class="field"><label>توضیحات</label><textarea class="text-input" id="pf-desc">' + esc(p ? p.description : '') + '</textarea></div>' +
      '<div class="field"><label>تصویر محصول (اختیاری — PNG/JPEG/WebP تا ۱.۵MB)</label><input type="file" id="pf-image" class="text-input" style="padding:8px;" accept="image/png,image/jpeg,image/webp"></div>' +
      (p && p.image ? '<div class="mb-8"><img src="' + esc(p.image) + '" style="max-height:70px;border-radius:10px;border:1px solid var(--border-main);"></div>' : '') +
      '<div class="field"><label>کشورهای قابل انتخاب</label><div class="row wrap" style="gap:6px;" id="pf-countries">' + countryChips + '</div></div>' +
      '<div class="row" style="gap:8px; justify-content:flex-end;">' +
        '<button type="button" class="btn-dark" onclick="admCloseModal()">انصراف</button>' +
        '<button type="button" class="btn-cyan" id="pf-save" onclick="admSaveProduct(' + (p ? p.id : 'null') + ')">ذخیره</button>' +
      '</div>'
    );
  };

  window.admSaveProduct = async function (id) {
    busy('pf-save', true, 'در حال ذخیره…');
    try {
      var countryIds = Array.prototype.map.call(
        document.querySelectorAll('#pf-countries .chip.on'),
        function (c) { return Number(c.dataset.cid); }
      );
      var body = {
        name_fa: $('pf-name').value,
        slug: $('pf-slug').value,
        name_en: $('pf-name-en').value,
        category_id: $('pf-cat').value ? Number($('pf-cat').value) : null,
        rate_per_gb: Number($('pf-rate').value),
        sort_order: Number($('pf-sort').value),
        min_volume: Number($('pf-minv').value),
        max_volume: Number($('pf-maxv').value),
        min_days: Number($('pf-mind').value),
        max_days: Number($('pf-maxd').value),
        duration_days: Number($('pf-durd').value),
        stock_status: $('pf-stock').value,
        delivery_type: $('pf-delivery').value,
        is_featured: $('pf-featured').value === '1',
        active: $('pf-active').value === '1',
        description: $('pf-desc').value,
        country_ids: countryIds
      };
      var file = $('pf-image').files[0];
      if (file) body.image = await readImageFile(file);

      if (id) await api('/api/admin/products/' + id, { method: 'PATCH', body: body });
      else await api('/api/admin/products', { method: 'POST', body: body });

      toast('محصول ذخیره شد.');
      admCloseModal();
      panels.products();
    } catch (e) {
      toast(e.message, 'err');
    } finally {
      busy('pf-save', false);
    }
  };

  function readImageFile(file) {
    return new Promise(function (resolve, reject) {
      if (file.size > 1500000) return reject(new Error('حجم تصویر نباید بیشتر از ۱.۵ مگابایت باشد.'));
      var fr = new FileReader();
      fr.onload = function () { resolve(fr.result); };
      fr.onerror = function () { reject(new Error('خواندن تصویر ممکن نشد')); };
      fr.readAsDataURL(file);
    });
  }

  window.admDeleteProduct = async function (id) {
    if (!confirm('این محصول حذف (یا غیرفعال) شود؟')) return;
    try {
      var d = await api('/api/admin/products/' + id, { method: 'DELETE' });
      toast(d.deactivated ? d.reason : 'محصول حذف شد.');
      panels.products();
    } catch (e) { toast(e.message, 'err'); }
  };

  /* ---------------- categories ---------------- */
  panels.categories = async function () {
    try {
      var d = await api('/api/admin/categories');
      cache.categories = d.categories;
      $('adm-panel').innerHTML =
        '<div class="row-between wrap"><div><h2>مدیریت دسته‌بندی‌ها</h2><div class="sub">دسته‌های اولیه: Dns ultra، WireGuard، HOST، 2000</div></div>' +
        '<button type="button" class="btn-cyan" onclick="admCatForm(null)">+ دسته جدید</button></div>' +
        '<div class="table-wrap"><table class="data-table"><thead><tr><th>نام</th><th>اسلاگ</th><th>ترتیب</th><th>وضعیت</th><th>عملیات</th></tr></thead><tbody>' +
        cache.categories.map(function (c) {
          return '<tr><td><b>' + esc(c.name_fa) + '</b></td><td dir="ltr">' + esc(c.slug) + '</td><td>' + c.sort_order + '</td>' +
            '<td>' + (c.active ? '<span class="badge badge-green">فعال</span>' : '<span class="badge badge-red">غیرفعال</span>') + '</td>' +
            '<td><div class="row" style="gap:6px;"><button type="button" class="tag-btn cyan" onclick="admCatForm(' + c.id + ')">ویرایش</button>' +
            '<button type="button" class="tag-btn red" onclick="admDeleteCat(' + c.id + ')">حذف</button></div></td></tr>';
        }).join('') + '</tbody></table></div>';
    } catch (e) { toast(e.message, 'err'); }
  };

  window.admCatForm = function (id) {
    var c = id ? cache.categories.find(function (x) { return x.id === id; }) : null;
    openModal(
      '<h3>' + (c ? 'ویرایش دسته‌بندی' : 'دسته جدید') + '</h3>' +
      '<div class="field"><label>نام فارسی *</label><input type="text" class="text-input" id="cf-name" value="' + esc(c ? c.name_fa : '') + '"></div>' +
      '<div class="field"><label>اسلاگ *</label><input type="text" class="text-input" dir="ltr" id="cf-slug" value="' + esc(c ? c.slug : '') + '" placeholder="my-category"></div>' +
      '<div class="field"><label>نام انگلیسی</label><input type="text" class="text-input" dir="ltr" id="cf-en" value="' + esc(c ? c.name_en : '') + '"></div>' +
      '<div class="field"><label>توضیحات</label><textarea class="text-input" id="cf-desc">' + esc(c ? c.description : '') + '</textarea></div>' +
      '<div class="grid-2">' +
        '<div class="field"><label>ترتیب</label><input type="number" class="text-input" id="cf-sort" value="' + (c ? c.sort_order : 0) + '"></div>' +
        '<div class="field"><label>فعال</label><select class="select-input" id="cf-active">' + opt('1','فعال',c && c.active ? '1':'0') + opt('0','غیرفعال',c && c.active ? '1':'0') + '</select></div>' +
      '</div>' +
      '<div class="row" style="gap:8px; justify-content:flex-end;">' +
        '<button type="button" class="btn-dark" onclick="admCloseModal()">انصراف</button>' +
        '<button type="button" class="btn-cyan" id="cf-save" onclick="admSaveCat(' + (c ? c.id : 'null') + ')">ذخیره</button>' +
      '</div>'
    );
  };

  window.admSaveCat = async function (id) {
    busy('cf-save', true, '…');
    try {
      var body = {
        name_fa: $('cf-name').value, slug: $('cf-slug').value, name_en: $('cf-en').value,
        description: $('cf-desc').value, sort_order: Number($('cf-sort').value),
        active: $('cf-active').value === '1'
      };
      if (id) await api('/api/admin/categories/' + id, { method: 'PATCH', body: body });
      else await api('/api/admin/categories', { method: 'POST', body: body });
      toast('ذخیره شد.'); admCloseModal(); panels.categories();
    } catch (e) { toast(e.message, 'err'); } finally { busy('cf-save', false); }
  };

  window.admDeleteCat = async function (id) {
    if (!confirm('این دسته حذف شود؟')) return;
    try { await api('/api/admin/categories/' + id, { method: 'DELETE' }); toast('حذف شد.'); panels.categories(); }
    catch (e) { toast(e.message, 'err'); }
  };

  /* ---------------- countries ---------------- */
  panels.countries = async function () {
    try {
      var d = await api('/api/admin/countries');
      cache.countries = d.countries;
      $('adm-panel').innerHTML =
        '<div class="row-between wrap"><div><h2>مدیریت کشورها و لوکیشن‌ها</h2><div class="sub">۱۴ کشور پیش‌فرض — قابل افزودن و ویرایش</div></div>' +
        '<button type="button" class="btn-cyan" onclick="admCountryForm(null)">+ کشور جدید</button></div>' +
        '<div class="table-wrap"><table class="data-table"><thead><tr><th>پرچم</th><th>نام</th><th>توضیح</th><th>ترتیب</th><th>وضعیت</th><th>عملیات</th></tr></thead><tbody>' +
        cache.countries.map(function (c) {
          return '<tr><td style="font-size:20px;">' + esc(c.flag || '🏳️') + '</td><td><b>' + esc(c.name_fa) + '</b><br><small dir="ltr">' + esc(c.slug) + '</small></td>' +
            '<td><small>' + esc(c.note) + '</small></td><td>' + c.sort_order + '</td>' +
            '<td>' + (c.active ? '<span class="badge badge-green">فعال</span>' : '<span class="badge badge-red">غیرفعال</span>') + '</td>' +
            '<td><div class="row" style="gap:6px;"><button type="button" class="tag-btn cyan" onclick="admCountryForm(' + c.id + ')">ویرایش</button>' +
            '<button type="button" class="tag-btn red" onclick="admDeleteCountry(' + c.id + ')">حذف</button></div></td></tr>';
        }).join('') + '</tbody></table></div>';
    } catch (e) { toast(e.message, 'err'); }
  };

  window.admCountryForm = function (id) {
    var c = id ? cache.countries.find(function (x) { return x.id === id; }) : null;
    openModal(
      '<h3>' + (c ? 'ویرایش کشور' : 'کشور جدید') + '</h3>' +
      '<div class="grid-2">' +
        '<div class="field"><label>نام فارسی *</label><input type="text" class="text-input" id="kf-name" value="' + esc(c ? c.name_fa : '') + '"></div>' +
        '<div class="field"><label>اسلاگ *</label><input type="text" class="text-input" dir="ltr" id="kf-slug" value="' + esc(c ? c.slug : '') + '"></div>' +
        '<div class="field"><label>نام انگلیسی</label><input type="text" class="text-input" dir="ltr" id="kf-en" value="' + esc(c ? c.name_en : '') + '"></div>' +
        '<div class="field"><label>پرچم (ایموجی)</label><input type="text" class="text-input" id="kf-flag" value="' + esc(c ? c.flag : '') + '"></div>' +
        '<div class="field"><label>توضیح / شهر</label><input type="text" class="text-input" id="kf-note" value="' + esc(c ? c.note : '') + '"></div>' +
        '<div class="field"><label>ترتیب</label><input type="number" class="text-input" id="kf-sort" value="' + (c ? c.sort_order : 0) + '"></div>' +
      '</div>' +
      '<div class="field"><label>فعال</label><select class="select-input" id="kf-active">' + opt('1','فعال',c && c.active ? '1':'0') + opt('0','غیرفعال',c && c.active ? '1':'0') + '</select></div>' +
      '<div class="row" style="gap:8px; justify-content:flex-end;">' +
        '<button type="button" class="btn-dark" onclick="admCloseModal()">انصراف</button>' +
        '<button type="button" class="btn-cyan" id="kf-save" onclick="admSaveCountry(' + (c ? c.id : 'null') + ')">ذخیره</button>' +
      '</div>'
    );
  };

  window.admSaveCountry = async function (id) {
    busy('kf-save', true, '…');
    try {
      var body = {
        name_fa: $('kf-name').value, slug: $('kf-slug').value, name_en: $('kf-en').value,
        flag: $('kf-flag').value, note: $('kf-note').value,
        sort_order: Number($('kf-sort').value), active: $('kf-active').value === '1'
      };
      if (id) await api('/api/admin/countries/' + id, { method: 'PATCH', body: body });
      else await api('/api/admin/countries', { method: 'POST', body: body });
      toast('ذخیره شد.'); admCloseModal(); panels.countries();
    } catch (e) { toast(e.message, 'err'); } finally { busy('kf-save', false); }
  };

  window.admDeleteCountry = async function (id) {
    if (!confirm('این کشور حذف (یا غیرفعال) شود؟')) return;
    try {
      var d = await api('/api/admin/countries/' + id, { method: 'DELETE' });
      toast(d.deactivated ? d.reason : 'حذف شد.');
      panels.countries();
    } catch (e) { toast(e.message, 'err'); }
  };

  /* ---------------- subscriptions ---------------- */
  var subState = { status: '', q: '' };
  panels.subscriptions = async function () {
    $('adm-panel').innerHTML =
      '<div class="row-between wrap"><div><h2>مدیریت اشتراک‌ها</h2><div class="sub">سرویس‌های تحویل‌شده، اعتبار، کانفیگ و تمدید</div></div>' +
      '<button type="button" class="btn-cyan" onclick="admSubForm(null)">+ اشتراک جدید</button></div>' +
      '<div class="toolbar">' +
        '<input type="text" class="text-input" id="sub-q" placeholder="جستجو: محصول، ایمیل، کانفیگ…" value="' + esc(subState.q) + '" oninput="subSearch(this.value)">' +
        '<select class="select-input" onchange="subStatus(this.value)">' +
          opt('', 'همه', subState.status) + opt('active', 'فعال', subState.status) + opt('pending', 'در انتظار', subState.status) +
          opt('expired', 'منقضی', subState.status) + opt('cancelled', 'لغو', subState.status) +
        '</select>' +
      '</div><div id="sub-list"><div class="skeleton"></div></div>';
    await loadSubs();
  };
  var subTimer = null;
  window.subSearch = function (v) { subState.q = v; clearTimeout(subTimer); subTimer = setTimeout(loadSubs, 320); };
  window.subStatus = function (v) { subState.status = v; loadSubs(); };

  async function loadSubs() {
    try {
      var d = await api('/api/admin/subscriptions?status=' + encodeURIComponent(subState.status) + '&q=' + encodeURIComponent(subState.q) + '&limit=200');
      var box = $('sub-list');
      if (!box) return;
      if (!d.items.length) { box.innerHTML = '<div class="empty-state">اشتراکی یافت نشد.</div>'; return; }
      box.innerHTML = '<div class="table-wrap"><table class="data-table"><thead><tr>' +
        '<th>#</th><th>مشتری</th><th>سرویس</th><th>حجم/مدت</th><th>اعتبار</th><th>وضعیت</th><th>عملیات</th>' +
        '</tr></thead><tbody>' +
        d.items.map(function (s) {
          return '<tr>' +
            '<td>' + s.id + '</td>' +
            '<td><small>' + esc(s.user_email) + '</small></td>' +
            '<td><b>' + esc(s.product_name) + '</b><br><small>' + esc(s.country_name || '') + '</small></td>' +
            '<td>' + s.volume_gb + ' گیگ / ' + s.duration_days + ' روز</td>' +
            '<td><small>' + faDate(s.start_at) + '<br>تا ' + faDate(s.end_at) + '</small></td>' +
            '<td><span class="badge ' + (s.status === 'active' ? 'badge-green' : s.status === 'expired' ? 'badge-red' : 'badge-amber') + '">' + esc(s.status) + '</span></td>' +
            '<td><div class="row" style="gap:6px;">' +
              '<button type="button" class="tag-btn cyan" onclick="admSubForm(' + s.id + ')">ویرایش</button>' +
              '<button type="button" class="tag-btn red" onclick="admDeleteSub(' + s.id + ')">حذف</button>' +
            '</div></td></tr>';
        }).join('') + '</tbody></table></div>';
    } catch (e) { toast(e.message, 'err'); }
  }

  window.admSubForm = async function (id) {
    try {
      var s = null;
      if (id) {
        var found = await api('/api/admin/subscriptions?limit=500&q=');
        s = found.items.find(function (x) { return x.id === id; }) || null;
      }
      var users = await api('/api/admin/users?limit=500');
      var userOpts = users.users.map(function (u) {
        return '<option value="' + u.id + '"' + (s && s.user_id === u.id ? ' selected' : '') + '>' + esc(u.email) + '</option>';
      }).join('');
      openModal(
        '<h3>' + (s ? 'ویرایش اشتراک #' + s.id : 'اشتراک جدید') + '</h3>' +
        (s ? '' : '<div class="field"><label>کاربر *</label><select class="select-input" id="sf-user">' + userOpts + '</select></div>') +
        '<div class="grid-2">' +
          '<div class="field"><label>نام سرویس *</label><input type="text" class="text-input" id="sf-name" value="' + esc(s ? s.product_name : '') + '"></div>' +
          '<div class="field"><label>کشور</label><input type="text" class="text-input" id="sf-country" value="' + esc(s ? s.country_name : '') + '"></div>' +
          '<div class="field"><label>حجم (گیگ)</label><input type="number" class="text-input" id="sf-vol" value="' + (s ? s.volume_gb : 50) + '"></div>' +
          '<div class="field"><label>مدت (روز)</label><input type="number" class="text-input" id="sf-days" value="' + (s ? s.duration_days : 30) + '"></div>' +
          '<div class="field"><label>وضعیت</label><select class="select-input" id="sf-status">' +
            ['pending','active','expired','cancelled'].map(function (x) { return opt(x, x, s ? s.status : 'active'); }).join('') +
          '</select></div>' +
          '<div class="field"><label>تاریخ پایان (اختیاری، ISO)</label><input type="text" class="text-input" dir="ltr" id="sf-end" placeholder="2027-01-01T00:00:00Z" value="' + esc(s && s.end_at ? s.end_at : '') + '"></div>' +
        '</div>' +
        '<div class="field"><label>متن کانفیگ</label><textarea class="text-input" id="sf-config">' + esc(s ? s.config_text : '') + '</textarea></div>' +
        '<div class="field"><label>فایل کانفیگ (اختیاری)</label><input type="file" id="sf-file" class="text-input" style="padding:8px;" accept=".txt,.conf,.ini,.json,text/plain"></div>' +
        '<div class="row" style="gap:8px; justify-content:flex-end;">' +
          '<button type="button" class="btn-dark" onclick="admCloseModal()">انصراف</button>' +
          '<button type="button" class="btn-cyan" id="sf-save" onclick="admSaveSub(' + (s ? s.id : 'null') + ')">ذخیره</button>' +
        '</div>'
      );
    } catch (e) { toast(e.message, 'err'); }
  };

  window.admSaveSub = async function (id) {
    busy('sf-save', true, '…');
    try {
      var body = {
        product_name: $('sf-name').value,
        country_name: $('sf-country').value,
        volume_gb: Number($('sf-vol').value),
        duration_days: Number($('sf-days').value),
        status: $('sf-status').value,
        end_at: $('sf-end').value || null,
        config_text: $('sf-config').value
      };
      if (!id) body.user_id = Number($('sf-user').value);
      var file = $('sf-file').files[0];
      if (file) {
        if (file.size > 64 * 1024) throw new Error('حجم فایل نباید بیشتر از ۶۴ کیلوبایت باشد.');
        body.config_file_data = await readTextFile(file);
        body.config_file_name = file.name;
      }
      if (id) await api('/api/admin/subscriptions/' + id, { method: 'PATCH', body: body });
      else await api('/api/admin/subscriptions', { method: 'POST', body: body });
      toast('ذخیره شد.'); admCloseModal(); loadSubs();
    } catch (e) { toast(e.message, 'err'); } finally { busy('sf-save', false); }
  };

  window.admDeleteSub = async function (id) {
    if (!confirm('این اشتراک حذف شود؟')) return;
    try { await api('/api/admin/subscriptions/' + id, { method: 'DELETE' }); toast('حذف شد.'); loadSubs(); }
    catch (e) { toast(e.message, 'err'); }
  };

  /* ---------------- users ---------------- */
  var userState = { q: '', role: '' };
  panels.users = async function () {
    $('adm-panel').innerHTML =
      '<div class="row-between wrap"><div><h2>مدیریت کاربران</h2><div class="sub">ساخت حساب کارمند/مدیر، تغییر نقش و وضعیت</div></div>' +
      '<button type="button" class="btn-cyan" onclick="admUserForm()">+ حساب جدید</button></div>' +
      '<div class="toolbar">' +
        '<input type="text" class="text-input" id="us-q" placeholder="جستجو: ایمیل، نام، تلفن…" value="' + esc(userState.q) + '" oninput="usSearch(this.value)">' +
        '<select class="select-input" onchange="usRole(this.value)">' +
          opt('', 'همه نقش‌ها', userState.role) + opt('customer', 'مشتری', userState.role) +
          opt('staff', 'کارمند', userState.role) + opt('admin', 'مدیر', userState.role) +
        '</select>' +
      '</div><div id="us-list"><div class="skeleton"></div></div>';
    await loadUsers();
  };
  var usTimer = null;
  window.usSearch = function (v) { userState.q = v; clearTimeout(usTimer); usTimer = setTimeout(loadUsers, 320); };
  window.usRole = function (v) { userState.role = v; loadUsers(); };

  async function loadUsers() {
    try {
      var d = await api('/api/admin/users?q=' + encodeURIComponent(userState.q) + '&role=' + encodeURIComponent(userState.role) + '&limit=200');
      cache.users = d.users;
      var box = $('us-list');
      if (!box) return;
      if (!d.users.length) { box.innerHTML = '<div class="empty-state">کاربری یافت نشد.</div>'; return; }
      box.innerHTML = '<div class="table-wrap"><table class="data-table"><thead><tr>' +
        '<th>#</th><th>ایمیل</th><th>نام</th><th>نقش</th><th>وضعیت</th><th>کیف پول</th><th>آخرین ورود</th><th>عملیات</th>' +
        '</tr></thead><tbody>' +
        d.users.map(function (u) {
          return '<tr>' +
            '<td>' + u.id + '</td>' +
            '<td dir="ltr">' + esc(u.email) + '</td>' +
            '<td>' + esc(u.name || '—') + '</td>' +
            '<td>' + (u.role === 'admin' ? '<span class="badge badge-cyan">مدیر ارشد</span>' : u.role === 'staff' ? '<span class="badge badge-amber">کارمند</span>' : '<span class="badge badge-muted">مشتری</span>') + '</td>' +
            '<td>' + (u.status === 'active' ? '<span class="badge badge-green">فعال</span>' : '<span class="badge badge-red">معلق</span>') + '</td>' +
            '<td>' + toman(u.wallet_balance) + '</td>' +
            '<td><small>' + faDate(u.last_login_at) + '</small></td>' +
            '<td><button type="button" class="tag-btn cyan" onclick="admUserForm(' + u.id + ')">ویرایش</button></td>' +
          '</tr>';
        }).join('') + '</tbody></table></div><div class="sub mt-10">مجموع: ' + en(d.total) + ' کاربر</div>';
    } catch (e) { toast(e.message, 'err'); }
  }

  window.admUserForm = function (id) {
    var u = id ? cache.users.find(function (x) { return x.id === id; }) : null;
    openModal(
      '<h3>' + (u ? 'ویرایش کاربر' : 'ساخت حساب جدید') + '</h3>' +
      (u ? '<div class="notice info">' + esc(u.email) + '</div>' :
        '<div class="field"><label>ایمیل *</label><input type="email" class="text-input" dir="ltr" id="uf-email"></div>' +
        '<div class="field"><label>رمز عبور *</label><input type="password" class="text-input" dir="ltr" id="uf-pass" minlength="8"></div>') +
      '<div class="grid-2">' +
        '<div class="field"><label>نام</label><input type="text" class="text-input" id="uf-name" value="' + esc(u ? u.name : '') + '"></div>' +
        '<div class="field"><label>تلفن</label><input type="text" class="text-input" dir="ltr" id="uf-phone" value="' + esc(u ? u.phone : '') + '"></div>' +
        '<div class="field"><label>نقش</label><select class="select-input" id="uf-role">' +
          opt('customer', 'مشتری', u ? u.role : 'customer') + opt('staff', 'کارمند', u ? u.role : 'customer') + opt('admin', 'مدیر ارشد', u ? u.role : 'customer') +
        '</select></div>' +
        '<div class="field"><label>وضعیت</label><select class="select-input" id="uf-status">' +
          opt('active', 'فعال', u ? u.status : 'active') + opt('suspended', 'معلق', u ? u.status : 'active') +
        '</select></div>' +
      '</div>' +
      (u ? '<div class="field"><label>رمز عبور جدید (خالی = بدون تغییر)</label><input type="password" class="text-input" dir="ltr" id="uf-pass" minlength="8"></div>' : '') +
      '<div class="row" style="gap:8px; justify-content:flex-end;">' +
        '<button type="button" class="btn-dark" onclick="admCloseModal()">انصراف</button>' +
        '<button type="button" class="btn-cyan" id="uf-save" onclick="admSaveUser(' + (u ? u.id : 'null') + ')">ذخیره</button>' +
      '</div>'
    );
  };

  window.admSaveUser = async function (id) {
    busy('uf-save', true, '…');
    try {
      var body = {
        name: $('uf-name').value,
        phone: $('uf-phone').value,
        role: $('uf-role').value,
        status: $('uf-status').value
      };
      var pass = $('uf-pass') ? $('uf-pass').value : '';
      if (pass) body.password = pass;
      if (id) {
        await api('/api/admin/users/' + id, { method: 'PATCH', body: body });
      } else {
        body.email = $('uf-email').value;
        await api('/api/admin/users', { method: 'POST', body: body });
      }
      toast('ذخیره شد.'); admCloseModal(); loadUsers();
    } catch (e) { toast(e.message, 'err'); } finally { busy('uf-save', false); }
  };

  /* ---------------- wallets ---------------- */
  panels.wallets = async function () {
    $('adm-panel').innerHTML =
      '<h2>مدیریت کیف پول کاربران</h2><div class="sub">موجودی‌ها در D1 ثبت می‌شوند؛ اصلاح دستی با ثبت سوابق انجام می‌شود.</div>' +
      '<div class="toolbar"><input type="text" class="text-input" id="wl-q" placeholder="جستجو: ایمیل یا نام…" oninput="wlSearch(this.value)"></div>' +
      '<div id="wl-list"><div class="skeleton"></div></div>';
    await loadWallets('');
  };
  var wlTimer = null;
  window.wlSearch = function (v) { clearTimeout(wlTimer); wlTimer = setTimeout(function () { loadWallets(v); }, 320); };

  async function loadWallets(q) {
    try {
      var d = await api('/api/admin/wallets?q=' + encodeURIComponent(q || ''));
      var box = $('wl-list');
      if (!box) return;
      if (!d.wallets.length) { box.innerHTML = '<div class="empty-state">کیف پولی یافت نشد.</div>'; return; }
      box.innerHTML =
        '<div class="notice info">جمع کل موجودی کیف پول‌ها: ' + toman(d.total_balance) + '</div>' +
        '<div class="table-wrap"><table class="data-table"><thead><tr><th>کاربر</th><th>موجودی</th><th>به‌روزرسانی</th><th>عملیات</th></tr></thead><tbody>' +
        d.wallets.map(function (w) {
          return '<tr><td><b>' + esc(w.name || '') + '</b><br><small dir="ltr">' + esc(w.email) + '</small></td>' +
            '<td><b>' + toman(w.balance) + '</b></td><td><small>' + faDate(w.updated_at) + '</small></td>' +
            '<td><button type="button" class="tag-btn cyan" onclick="admAdjustWallet(' + w.user_id + ', \'' + esc(w.email) + '\', ' + w.balance + ')">اصلاح موجودی</button></td></tr>';
        }).join('') + '</tbody></table></div>';
    } catch (e) { toast(e.message, 'err'); }
  }

  window.admAdjustWallet = function (userId, email, balance) {
    openModal(
      '<h3>اصلاح موجودی کیف پول</h3>' +
      '<div class="notice info">' + esc(email) + ' — موجودی فعلی: ' + toman(balance) + '</div>' +
      '<div class="grid-2">' +
        '<div class="field"><label>مبلغ (تومان) *</label><input type="number" class="text-input" id="wa-amount" min="1"></div>' +
        '<div class="field"><label>نوع</label><select class="select-input" id="wa-dir">' +
          '<option value="credit">افزایش (بستانکاری)</option><option value="debit">کاهش (بدهکاری)</option>' +
        '</select></div>' +
      '</div>' +
      '<div class="field"><label>دلیل (الزامی)</label><input type="text" class="text-input" id="wa-reason" placeholder="مثلاً: بازگشت وجه سفارش X"></div>' +
      '<div class="row" style="gap:8px; justify-content:flex-end;">' +
        '<button type="button" class="btn-dark" onclick="admCloseModal()">انصراف</button>' +
        '<button type="button" class="btn-cyan" id="wa-save" onclick="admSaveWallet(' + userId + ')">ثبت</button>' +
      '</div>'
    );
  };

  window.admSaveWallet = async function (userId) {
    busy('wa-save', true, '…');
    try {
      await api('/api/admin/wallets/' + userId + '/adjust', {
        method: 'POST',
        body: { amount: Number($('wa-amount').value), direction: $('wa-dir').value, reason: $('wa-reason').value }
      });
      toast('موجودی به‌روزرسانی شد.'); admCloseModal(); loadWallets('');
    } catch (e) { toast(e.message, 'err'); } finally { busy('wa-save', false); }
  };

  /* ---------------- transactions ---------------- */
  panels.transactions = async function () {
    $('adm-panel').innerHTML =
      '<div class="row-between wrap"><div><h2>تراکنش‌های کیف پول</h2><div class="sub">تاریخچه کامل تمام تغییرات موجودی</div></div>' +
      '<div class="row" style="gap:8px;">' +
        '<button type="button" class="btn-dark btn-sm" onclick="admExport(\'transactions\',\'csv\')">خروجی CSV</button>' +
        '<button type="button" class="btn-dark btn-sm" onclick="admExport(\'transactions\',\'json\')">خروجی JSON</button>' +
      '</div></div>' +
      '<div id="tx-list"><div class="skeleton"></div></div>';
    try {
      var d = await api('/api/admin/transactions?limit=300');
      var box = $('tx-list');
      if (!d.transactions.length) { box.innerHTML = '<div class="empty-state">تراکنشی ثبت نشده است.</div>'; return; }
      box.innerHTML = '<div class="table-wrap"><table class="data-table"><thead><tr>' +
        '<th>#</th><th>کاربر</th><th>نوع</th><th>جهت</th><th>مبلغ</th><th>مانده</th><th>شرح</th><th>تاریخ</th>' +
        '</tr></thead><tbody>' +
        d.transactions.map(function (t) {
          return '<tr><td>' + t.id + '</td><td><small>' + esc(t.email) + '</small></td>' +
            '<td>' + esc(t.type) + '</td>' +
            '<td>' + (t.direction === 'credit' ? '<span class="badge badge-green">واریز</span>' : '<span class="badge badge-red">برداشت</span>') + '</td>' +
            '<td>' + toman(t.amount) + '</td><td>' + toman(t.balance_after) + '</td>' +
            '<td><small>' + esc(t.description) + '</small></td><td><small>' + faDate(t.created_at) + '</small></td></tr>';
        }).join('') + '</tbody></table></div>';
    } catch (e) { toast(e.message, 'err'); }
  };

  /* ---------------- discounts ---------------- */
  panels.discounts = async function () {
    try {
      var d = await api('/api/admin/discounts');
      panels._discounts = d.discounts;
      $('adm-panel').innerHTML =
        '<div class="row-between wrap"><div><h2>کدهای تخفیف</h2><div class="sub">درصدی یا مبلغی — با سقف استفاده و تاریخ انقضا</div></div>' +
        '<button type="button" class="btn-cyan" onclick="admDiscountForm(null)">+ کد جدید</button></div>' +
        '<div class="table-wrap"><table class="data-table"><thead><tr>' +
        '<th>کد</th><th>نوع</th><th>مقدار</th><th>استفاده</th><th>حداقل خرید</th><th>انقضا</th><th>وضعیت</th><th>عملیات</th>' +
        '</tr></thead><tbody>' +
        d.discounts.map(function (c) {
          return '<tr><td dir="ltr"><b>' + esc(c.code) + '</b></td>' +
            '<td>' + (c.type === 'percent' ? 'درصدی' : 'مبلغی') + '</td>' +
            '<td>' + (c.type === 'percent' ? c.value + '٪' : toman(c.value)) + '</td>' +
            '<td>' + c.used_count + (c.max_uses ? ' از ' + c.max_uses : ' (نامحدود)') + '</td>' +
            '<td>' + (c.min_amount ? toman(c.min_amount) : '—') + '</td>' +
            '<td><small>' + (c.expires_at ? faDate(c.expires_at) : '—') + '</small></td>' +
            '<td>' + (c.active ? '<span class="badge badge-green">فعال</span>' : '<span class="badge badge-red">غیرفعال</span>') + '</td>' +
            '<td><div class="row" style="gap:6px;"><button type="button" class="tag-btn cyan" onclick="admDiscountForm(' + c.id + ')">ویرایش</button>' +
            '<button type="button" class="tag-btn red" onclick="admDeleteDiscount(' + c.id + ')">حذف</button></div></td></tr>';
        }).join('') + '</tbody></table></div>';
    } catch (e) { toast(e.message, 'err'); }
  };

  window.admDiscountForm = function (id) {
    var list = panels._discounts || [];
    var c = id ? list.find(function (x) { return x.id === id; }) : null;
    if (id && !c) {
      api('/api/admin/discounts').then(function (d) {
        panels._discounts = d.discounts;
        admDiscountForm(id);
      }).catch(function (e) { toast(e.message, 'err'); });
      return;
    }
    openModal(
      '<h3>' + (c ? 'ویرایش کد تخفیف' : 'کد تخفیف جدید') + '</h3>' +
      (c ? '' : '<div class="field"><label>کد *</label><input type="text" class="text-input" dir="ltr" id="df-code" placeholder="AT15"></div>') +
      '<div class="grid-2">' +
        '<div class="field"><label>نوع</label><select class="select-input" id="df-type">' +
          opt('percent', 'درصدی', c ? c.type : 'percent') + opt('fixed', 'مبلغی (تومان)', c ? c.type : 'percent') + '</select></div>' +
        '<div class="field"><label>مقدار *</label><input type="number" class="text-input" id="df-value" min="1" value="' + (c ? c.value : 10) + '"></div>' +
        '<div class="field"><label>سقف استفاده (۰ = نامحدود)</label><input type="number" class="text-input" id="df-max" min="0" value="' + (c ? c.max_uses : 0) + '"></div>' +
        '<div class="field"><label>حداقل مبلغ سبد (تومان)</label><input type="number" class="text-input" id="df-min" min="0" value="' + (c ? c.min_amount : 0) + '"></div>' +
        '<div class="field"><label>تاریخ انقضا (اختیاری، ISO)</label><input type="text" class="text-input" dir="ltr" id="df-exp" placeholder="2027-01-01" value="' + esc(c && c.expires_at ? c.expires_at : '') + '"></div>' +
        '<div class="field"><label>فعال</label><select class="select-input" id="df-active">' + opt('1', 'فعال', c && c.active ? '1' : '0') + opt('0', 'غیرفعال', c && c.active ? '1' : '0') + '</select></div>' +
      '</div>' +
      '<div class="row" style="gap:8px; justify-content:flex-end;">' +
        '<button type="button" class="btn-dark" onclick="admCloseModal()">انصراف</button>' +
        '<button type="button" class="btn-cyan" id="df-save" onclick="admSaveDiscount(' + (c ? c.id : 'null') + ')">ذخیره</button>' +
      '</div>'
    );
  };

  window.admSaveDiscount = async function (id) {
    busy('df-save', true, '…');
    try {
      var body = {
        type: $('df-type').value,
        value: Number($('df-value').value),
        max_uses: Number($('df-max').value),
        min_amount: Number($('df-min').value),
        expires_at: $('df-exp').value || null,
        active: $('df-active').value === '1'
      };
      if (!id) body.code = $('df-code').value;
      if (id) await api('/api/admin/discounts/' + id, { method: 'PATCH', body: body });
      else await api('/api/admin/discounts', { method: 'POST', body: body });
      toast('ذخیره شد.'); admCloseModal(); panels.discounts();
    } catch (e) { toast(e.message, 'err'); } finally { busy('df-save', false); }
  };

  window.admDeleteDiscount = async function (id) {
    if (!confirm('این کد حذف شود؟')) return;
    try { await api('/api/admin/discounts/' + id, { method: 'DELETE' }); toast('حذف شد.'); panels.discounts(); }
    catch (e) { toast(e.message, 'err'); }
  };

  /* ---------------- reports ---------------- */
  panels.reports = async function () {
    var entities = [
      ['orders', 'سفارش‌ها'], ['receipts', 'رسیدهای واریزی'], ['transactions', 'تراکنش‌های کیف پول'],
      ['users', 'کاربران'], ['subscriptions', 'اشتراک‌ها'], ['products', 'محصولات']
    ];
    $('adm-panel').innerHTML =
      '<h2>گزارش فروش و خروجی‌ها</h2>' +
      '<div class="sub">خروجی CSV برای اکسل و JSON برای سایر سیستم‌ها — حداکثر ۱۰٬۰۰۰ ردیف آخر.</div>' +
      '<div class="table-wrap"><table class="data-table"><thead><tr><th>موجودیت</th><th>خروجی CSV</th><th>خروجی JSON</th></tr></thead><tbody>' +
      entities.map(function (e) {
        return '<tr><td><b>' + e[1] + '</b></td>' +
          '<td><button type="button" class="tag-btn green" onclick="admExport(\'' + e[0] + '\',\'csv\')">دانلود CSV</button></td>' +
          '<td><button type="button" class="tag-btn cyan" onclick="admExport(\'' + e[0] + '\',\'json\')">دانلود JSON</button></td></tr>';
      }).join('') + '</tbody></table></div>' +
      '<div class="notice info mt-16">همه خروجی‌ها از همین مسیر (/admin) و فقط با نشست مدیر معتبر قابل دریافت هستند.</div>';
  };

  /* ---------------- settings ---------------- */
  panels.settings = async function () {
    try {
      var d = await api('/api/admin/settings');
      var s = d.settings;
      $('adm-panel').innerHTML =
        '<h2>تنظیمات فروشگاه</h2><div class="sub">شماره کارت، اطلاعات تماس، روش‌های پرداخت و اطلاعیه</div>' +
        '<div class="grid-2">' +
          '<div class="list-card"><h3 style="font-size:14px;font-weight:900;margin-bottom:10px;">هویت فروشگاه</h3>' +
            field('st-name', 'نام فروشگاه', s.store_name) +
            field('st-tag', 'شعار', s.store_tagline) +
            '<div class="field"><label>توضیحات</label><textarea class="text-input" id="st-desc">' + esc(s.store_description) + '</textarea></div>' +
            field('st-email', 'ایمیل تماس', s.contact_email, 'ltr') +
            field('st-phone', 'تلفن تماس', s.contact_phone, 'ltr') +
            field('st-tg', 'تلگرام', s.telegram, 'ltr') +
            field('st-ig', 'اینستاگرام', s.instagram, 'ltr') +
          '</div>' +
          '<div class="list-card"><h3 style="font-size:14px;font-weight:900;margin-bottom:10px;">پرداخت کارت به کارت</h3>' +
            field('st-card', 'شماره کارت', s.card_number, 'ltr') +
            field('st-holder', 'به نام', s.card_holder) +
            field('st-bank', 'بانک', s.bank_name) +
            '<div class="notice">شماره کارت مشتریان در صفحه خرید و فاکتور نمایش داده می‌شود.</div>' +
            '<h3 style="font-size:14px;font-weight:900;margin:14px 0 10px;">کیف پول</h3>' +
            field('st-min', 'حداقل شارژ (تومان)', s.min_topup_toman, 'ltr') +
            field('st-max', 'حداکثر شارژ (تومان)', s.max_topup_toman, 'ltr') +
            toggle('st-wallet', 'پرداخت از کیف پول', s.wallet_enabled) +
            toggle('st-cardpay', 'پرداخت کارت به کارت', s.card_payment_enabled) +
            toggle('st-gateway', 'درگاه آنلاین (فقط پس از اتصال API واقعی)', s.gateway_enabled) +
          '</div>' +
        '</div>' +
        '<div class="list-card mt-10"><h3 style="font-size:14px;font-weight:900;margin-bottom:10px;">اطلاعیه و حالت تعمیر</h3>' +
          '<div class="field"><label>اطلاعیه بالای سایت (خالی = بدون اطلاعیه)</label><input type="text" class="text-input" id="st-ann" value="' + esc(s.announcement || '') + '"></div>' +
          '<div class="field"><label>یادداشت تحویل</label><textarea class="text-input" id="st-delivery">' + esc(s.delivery_note || '') + '</textarea></div>' +
          toggle('st-maint', 'حالت تعمیر (توقف موقت API عمومی)', s.maintenance_mode) +
        '</div>' +
        '<div class="row" style="gap:8px;"><button type="button" class="btn-cyan" id="st-save" onclick="admSaveSettings()">ذخیره تنظیمات</button></div>';
    } catch (e) { toast(e.message, 'err'); }
  };

  function field(id, label, value, dir) {
    return '<div class="field"><label>' + label + '</label><input type="text" class="text-input" id="' + id + '" value="' + esc(value == null ? '' : value) + '"' + (dir ? ' dir="' + dir + '"' : '') + '></div>';
  }
  function toggle(id, label, on) {
    return '<div class="field"><label>' + label + '</label><select class="select-input" id="' + id + '">' +
      opt('1', 'فعال', on ? '1' : '0') + opt('0', 'غیرفعال', on ? '1' : '0') + '</select></div>';
  }

  window.admSaveSettings = async function () {
    busy('st-save', true, 'در حال ذخیره…');
    try {
      var body = {
        store_name: $('st-name').value,
        store_tagline: $('st-tag').value,
        store_description: $('st-desc').value,
        contact_email: $('st-email').value,
        contact_phone: $('st-phone').value,
        telegram: $('st-tg').value,
        instagram: $('st-ig').value,
        card_number: $('st-card').value,
        card_holder: $('st-holder').value,
        bank_name: $('st-bank').value,
        min_topup_toman: Number($('st-min').value),
        max_topup_toman: Number($('st-max').value),
        wallet_enabled: $('st-wallet').value === '1',
        card_payment_enabled: $('st-cardpay').value === '1',
        gateway_enabled: $('st-gateway').value === '1',
        announcement: $('st-ann').value,
        delivery_note: $('st-delivery').value,
        maintenance_mode: $('st-maint').value === '1'
      };
      await api('/api/admin/settings', { method: 'PATCH', body: body });
      toast('تنظیمات ذخیره شد.');
    } catch (e) { toast(e.message, 'err'); } finally { busy('st-save', false); }
  };

  /* ---------------- activity log ---------------- */
  panels.activity = async function () {
    $('adm-panel').innerHTML =
      '<h2>گزارش فعالیت مدیران</h2><div class="sub">لاگ اقدامات مدیران، پرداخت‌ها و تغییرات تنظیمات</div>' +
      '<div id="ac-list"><div class="skeleton"></div></div>';
    try {
      var d = await api('/api/admin/activity?limit=300');
      var box = $('ac-list');
      if (!d.items.length) { box.innerHTML = '<div class="empty-state">فعالیتی ثبت نشده است.</div>'; return; }
      box.innerHTML = '<div class="table-wrap"><table class="data-table"><thead><tr>' +
        '<th>زمان</th><th>کاربر</th><th>عملیات</th><th>موضوع</th><th>جزئیات</th><th>IP</th>' +
        '</tr></thead><tbody>' +
        d.items.map(function (a) {
          return '<tr><td><small>' + faDate(a.created_at) + '</small></td>' +
            '<td><small>' + esc(a.actor_email) + '</small></td>' +
            '<td><span class="badge badge-cyan">' + esc(a.action) + '</span></td>' +
            '<td><small>' + esc(a.entity) + ' ' + esc(a.entity_id) + '</small></td>' +
            '<td><small>' + esc(a.detail) + '</small></td>' +
            '<td><small dir="ltr">' + esc(a.ip) + '</small></td></tr>';
        }).join('') + '</tbody></table></div>';
    } catch (e) { toast(e.message, 'err'); }
  };

  /* expose for the second half of the panel */
  window.__adm = {
    api: api, toast: toast, esc: esc, en: en, toman: toman, faDate: faDate,
    openModal: openModal, opt: opt, busy: busy, panels: panels, cache: cache,
    statusBadge: statusBadge, reloadPanel: reloadPanel, statCard: statCard,
    setCurrent: function (p) { current = p; }, getCurrent: function () { return current; }
  };

  /* ---------------- boot ---------------- */
  async function init() {
    try {
      var b = await api('/api/admin/bootstrap');
      if (b.needs_admin && !b.has_secret) { show('admin-bootstrap-view'); return; }
      if (b.needs_admin && b.has_secret) {
        // secrets will create it on this very call path — re-check
        var b2 = await api('/api/admin/bootstrap');
        if (b2.needs_admin) { show('admin-bootstrap-view'); return; }
      }
    } catch (e) { /* fall through to login */ }
    try {
      var s = await api('/api/auth/session');
      if (s.user && s.is_admin) {
        csrf = s.csrf_token; me = s.user;
        show('admin-app');
        $('adm-who').textContent = (me.name || me.email) + ' — ' + (me.role === 'admin' ? 'مدیر ارشد' : 'ارائه‌دهنده خدمات');
        admGo('dashboard');
        return;
      }
    } catch (e) { /* ignore */ }
    show('admin-login-view');
  }

  init();
})();
