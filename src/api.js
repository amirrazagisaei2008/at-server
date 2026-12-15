const enc = new TextEncoder();
const COUNTRIES = [
  ['de','آلمان'],['ae','امارات'],['tr','ترکیه'],['cn','چین'],['gb','انگلیس'],['sa','عربستان'],['us','آمریکا'],
  ['jp','ژاپن'],['om','عمان'],['se','سوئد'],['ca','کانادا'],['no','نروژ'],['dk','دانمارک'],['br','برزیل']
];
const COOKIE = 'at_session';
const ADMIN_ID = 'admin';
const ADMIN_EMAIL = 'admin@at-server.invalid';

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type':'application/json; charset=utf-8', 'cache-control':'no-store', 'x-content-type-options':'nosniff', ...headers } });
}
function fail(message, status = 400) { return json({ error: message }, status); }
function randomId(prefix='') { return prefix + crypto.randomUUID(); }
async function digest(value) { return [...new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(value)))].map(x=>x.toString(16).padStart(2,'0')).join(''); }
async function hmacHex(key, message) {
  const cryptoKey = await crypto.subtle.importKey('raw', enc.encode(key), { name:'HMAC', hash:'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', cryptoKey, enc.encode(message));
  return [...new Uint8Array(sig)].map(x=>x.toString(16).padStart(2,'0')).join('');
}
function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
async function hashPassword(password, salt = crypto.getRandomValues(new Uint8Array(16))) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name:'PBKDF2', hash:'SHA-256', salt, iterations:210000 }, key, 256);
  const b64 = btoa(String.fromCharCode(...new Uint8Array(bits)));
  return `${[...salt].map(x=>x.toString(16).padStart(2,'0')).join('')}.${b64}`;
}
async function verifyPassword(password, stored) {
  if (!stored || !stored.includes('.')) return false;
  const [saltHex, expected] = stored.split('.');
  const salt = new Uint8Array(saltHex.match(/.{2}/g)?.map(x=>parseInt(x,16)) || []);
  if (salt.length !== 16) return false;
  const actual = await hashPassword(password, salt);
  return actual.split('.')[1] === expected;
}
function cookie(token, maxAge) { return `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`; }
function readCookie(request, name) {
  return (request.headers.get('Cookie') || '').split(';').map(x=>x.trim()).find(x=>x.startsWith(name+'='))?.slice(name.length+1) || '';
}
function httpError(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  return error;
}
async function body(request) {
  const len = Number(request.headers.get('content-length') || 0);
  if (len > 16000) throw httpError('درخواست بیش از حد بزرگ است.', 413);
  let data;
  try { data = await request.json(); }
  catch { throw httpError('بدنهٔ درخواست JSON معتبر نیست.', 400); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw httpError('بدنهٔ درخواست معتبر نیست.', 400);
  return data;
}
function sameOrigin(request) {
  const origin = request.headers.get('Origin');
  return !origin || origin === new URL(request.url).origin;
}
function adminIdentity() {
  return { id:ADMIN_ID, email:ADMIN_EMAIL, display_name:'مدیر', telegram:'', role:'admin' };
}
async function adminUserFor(request, env) {
  if (!env.ADMIN_PASSWORD || env.ADMIN_PASSWORD.length < 12) return null;
  const token = readCookie(request, COOKIE);
  if (!token.startsWith('admin.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const expiresAt = Number(parts[1]);
  if (!Number.isInteger(expiresAt) || expiresAt <= Math.floor(Date.now()/1000)) return null;
  const expected = await hmacHex(env.ADMIN_PASSWORD, `admin.${parts[1]}`);
  if (!timingSafeEqual(parts[2], expected)) return null;
  return adminIdentity();
}
async function userFor(request, env) {
  const admin = await adminUserFor(request, env);
  if (admin) return admin;
  const token = readCookie(request, COOKIE);
  if (!token || token.startsWith('admin.')) return null;
  const tokenHash = await digest(token);
  const row = await env.DB.prepare(`SELECT u.id,u.email,u.display_name,u.telegram,u.role FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?`).bind(tokenHash, Math.floor(Date.now()/1000)).first();
  if (!row || row.role === 'admin') return null;
  return row;
}
async function requireUser(request, env, admin=false) {
  const user = await userFor(request, env);
  if (!user) return { error: fail('ابتدا وارد حساب شوید.', 401) };
  if (admin && user.role !== 'admin') return { error: fail('دسترسی مدیر لازم است.', 403) };
  return { user };
}
async function cacheDelete(env, key) { try { await env.CACHE?.delete(key); } catch {} }
async function releaseCoupon(env, code) {
  if (!code) return;
  try { await env.DB.prepare('UPDATE coupons SET used_count = MAX(0, used_count - 1) WHERE code=?').bind(code).run(); } catch {}
}
function detectImageType(b) {
  if (b.length>=3 && b[0]===0xff && b[1]===0xd8 && b[2]===0xff) return 'image/jpeg';
  if (b.length>=8 && b[0]===0x89 && b[1]===0x50 && b[2]===0x4e && b[3]===0x47 && b[4]===0x0d && b[5]===0x0a && b[6]===0x1a && b[7]===0x0a) return 'image/png';
  if (b.length>=12 && b[0]===0x52 && b[1]===0x49 && b[2]===0x46 && b[3]===0x46 && b[8]===0x57 && b[9]===0x45 && b[10]===0x42 && b[11]===0x50) return 'image/webp';
  return '';
}
async function rateAllowed(request, env, action, max=12) {
  if (!env.CACHE) return true;
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const key = `rate:${action}:${await digest(ip)}`;
  try {
    const current = Number(await env.CACHE.get(key) || 0);
    if (current >= max) return false;
    await env.CACHE.put(key, String(current+1), { expirationTtl: 900 });
  } catch {}
  return true;
}

export async function onRequest({ request, env }) {
  try {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const method = request.method.toUpperCase();
    if (method !== 'GET' && !sameOrigin(request)) return fail('درخواست از مبدأ نامعتبر پذیرفته نشد.', 403);

    if (path === '/api/health' && method === 'GET') return json({ ok:true });

    if (path === '/api/products' && method === 'GET') {
      const cached = await env.CACHE?.get('public:products', 'json').catch(()=>null);
      if (cached) return json({ products:cached });
      const { results=[] } = await env.DB.prepare('SELECT id,name,rate,ping,description FROM products WHERE active=1 ORDER BY name').all();
      await env.CACHE?.put('public:products', JSON.stringify(results), { expirationTtl: 60 }).catch(()=>{});
      return json({ products:results });
    }

    if (path === '/api/public-config' && method === 'GET') {
      const { results=[] } = await env.DB.prepare("SELECT key,value FROM settings WHERE key IN ('card_number','card_holder','support_contact')").all();
      return json({ settings:Object.fromEntries(results.map(x=>[x.key,x.value])) });
    }

    if (path === '/api/auth/register' && method === 'POST') {
      if (!await rateAllowed(request, env, 'register', 8)) return fail('تلاش‌های زیادی انجام شد. ۱۵ دقیقه دیگر دوباره تلاش کنید.', 429);
      const b = await body(request);
      const username = String(b.username || b.telegram_id || '').trim().replace(/^@/,'');
      const password = String(b.password||'');
      if (!/^[\p{L}\p{N}_\- ]{3,32}$/u.test(username)) return fail('اسم کاربری معتبر وارد کنید؛ ۳ تا ۳۲ نویسه و فقط حروف، عدد، زیرخط، خط تیره یا فاصله.');
      if (password.length < 12 || password.length > 128) return fail('رمز عبور باید حداقل ۱۲ و حداکثر ۱۲۸ نویسه باشد.');
      const dup = await env.DB.prepare("SELECT 1 AS x FROM users WHERE display_name=? OR telegram=? LIMIT 1").bind(username, '@'+username).first();
      if (dup) return fail('این اسم کاربری قبلاً ثبت شده است.', 409);
      const id = randomId('usr_');
      const email = `${randomId('u-')}@users.invalid`;
      const passwordHash = await hashPassword(password);
      try { await env.DB.prepare("INSERT INTO users(id,email,password_hash,display_name,telegram,role) VALUES(?,?,?,?,?,'customer')").bind(id,email,passwordHash,username,'').run(); }
      catch { return fail('این اسم کاربری قبلاً ثبت شده یا اطلاعات نامعتبر است.', 409); }
      return await createSession(id, request, env, { id,email,display_name:username,telegram:'',role:'customer' });
    }

    if (path === '/api/auth/login' && method === 'POST') {
      if (!await rateAllowed(request, env, 'login', 15)) return fail('تلاش‌های زیادی انجام شد. ۱۵ دقیقه دیگر دوباره تلاش کنید.', 429);
      const b = await body(request);
      const username = String(b.username || b.telegram_id || '').trim().replace(/^@/,'');
      const password = String(b.password||'');
      if (!/^[\p{L}\p{N}_\- ]{3,32}$/u.test(username)) return fail('اسم کاربری یا رمز عبور اشتباه است.', 401);
      const { results=[] } = await env.DB.prepare("SELECT id,email,password_hash,display_name,telegram,role FROM users WHERE role='customer' AND (display_name=? OR telegram=?) LIMIT 10").bind(username, '@'+username).all();
      let row = null;
      for (const candidate of results) { if (await verifyPassword(password, candidate.password_hash)) { row = candidate; break; } }
      if (!row) return fail('اسم کاربری یا رمز عبور اشتباه است.', 401);
      return await createSession(row.id, request, env, row);
    }

    if (path === '/api/admin/login' && method === 'POST') {
      if (!env.ADMIN_PASSWORD || env.ADMIN_PASSWORD.length<12) return fail('Secret با نام ADMIN_PASSWORD هنوز تنظیم نشده یا کمتر از ۱۲ نویسه است.', 503);
      if (!await rateAllowed(request, env, 'admin-login', 10)) return fail('تلاش‌های زیادی انجام شد. کمی بعد دوباره امتحان کنید.',429);
      const b=await body(request);
      const supplied=String(b.password||'');
      if (!supplied || await digest(supplied)!==await digest(env.ADMIN_PASSWORD)) return fail('رمز مدیر اشتباه است.',401);
      return await createAdminSession(env);
    }

    if (path === '/api/auth/me' && method === 'GET') {
      const user = await userFor(request, env);
      return user ? json({ user }) : fail('وارد نشده‌اید.', 401);
    }
    if (path === '/api/auth/logout' && method === 'POST') {
      const token = readCookie(request, COOKIE);
      if (token) await env.DB.prepare('DELETE FROM sessions WHERE token_hash=?').bind(await digest(token)).run();
      return json({ ok:true }, 200, { 'set-cookie':cookie('',0) });
    }

    if (path === '/api/orders' && method === 'GET') {
      const auth = await requireUser(request, env); if (auth.error) return auth.error;
      const { results=[] } = await env.DB.prepare("SELECT id,product_name,rate,country_name,volume,days,subtotal,discount,total,coupon_code,payment_reference,status,admin_note,CASE WHEN status='paid' THEN delivery_info ELSE '' END AS delivery_info,receipt_uploaded_at,receipt_expires_at,created_at FROM orders WHERE user_id=? ORDER BY created_at DESC LIMIT 100").bind(auth.user.id).all();
      return json({ orders:results });
    }
    if (path === '/api/orders' && method === 'POST') {
      const auth = await requireUser(request, env); if (auth.error) return auth.error;
      const contentType = request.headers.get('content-type') || '';
      const isMultipart = contentType.toLowerCase().startsWith('multipart/form-data');
      const contentLength = Number(request.headers.get('content-length') || 0);
      if (isMultipart && contentLength > 4 * 1024 * 1024 + 65536) return fail('حجم درخواست بیش از حد مجاز است؛ عکس را کوچک‌تر کنید.', 413);
      let b, receiptFile = null;
      if (isMultipart) {
        const form = await request.formData();
        b = Object.fromEntries(['product_id','volume','days','country_code','contact','payment_reference','coupon_code'].map(k=>[k,form.get(k)||'']));
        const candidate = form.get('receipt');
        if (candidate && typeof candidate.arrayBuffer === 'function' && candidate.size > 0) receiptFile = candidate;
      } else {
        b = await body(request);
        receiptFile = b.receipt || null;
      }
      const productId = String(b.product_id||'');
      const volume = Number(b.volume), days = Number(b.days);
      const country = COUNTRIES.find(x=>x[0]===String(b.country_code||''));
      const contact = String(auth.user.telegram || auth.user.display_name || '').trim().slice(0,100);
      const ref = String(b.payment_reference||'').trim().slice(0,100);
      const code = String(b.coupon_code||'').trim().toUpperCase().slice(0,32);
      if (!Number.isInteger(volume) || volume<5 || volume>1000 || !Number.isInteger(days) || days<1 || days>90 || !country || !contact) return fail('اطلاعات سفارش معتبر نیست.');
      if (!ref) return fail('شماره پیگیری یا چهار رقم آخر کارت واریزی را وارد کنید.');
      if (!isMultipart || !receiptFile || receiptFile.size<1) return fail('عکس رسید پرداخت را انتخاب کنید.');
      if (receiptFile.size > 4 * 1024 * 1024) return fail('حجم عکس باید حداکثر ۴ مگابایت باشد.', 413);
      const receiptBytes = new Uint8Array(await receiptFile.arrayBuffer());
      const receiptType = detectImageType(receiptBytes);
      if (!receiptType) return fail('فرمت عکس پشتیبانی نمی‌شود؛ JPG، PNG یا WebP بفرستید.');
      const product = await env.DB.prepare('SELECT id,name,rate FROM products WHERE id=? AND active=1').bind(productId).first();
      if (!product) return fail('این محصول در حال حاضر فعال نیست.', 404);
      const subtotal = product.rate * volume;
      let percent = 0;
      if (code) {
        const coupon = await env.DB.prepare('SELECT percent FROM coupons WHERE code=?').bind(code).first();
        if (!coupon) return fail('کد تخفیف معتبر یا فعال نیست.');
        percent = coupon.percent;
        const applied = await env.DB.prepare("UPDATE coupons SET used_count=used_count+1 WHERE code=? AND active=1 AND (expires_at IS NULL OR expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')) AND (max_uses IS NULL OR used_count < max_uses)").bind(code).run();
        if (!applied?.meta?.changes) return fail('کد تخفیف معتبر یا فعال نیست.');
      }
      const discount = Math.floor(subtotal * percent / 100);
      const total = subtotal - discount;
      const id = randomId('AT-');
      const receiptKey = `receipt:${id}`;
      const uploadedAt = new Date().toISOString();
      const expiresAt = Math.floor(Date.now()/1000) + 7*24*60*60;
      try {
        await env.CACHE.put(receiptKey,receiptBytes,{expirationTtl:7*24*60*60,metadata:{contentType:receiptType,uploadedAt}});
      } catch (e) {
        await releaseCoupon(env, code);
        throw e;
      }
      try {
        await env.DB.prepare(`INSERT INTO orders(id,user_id,product_id,product_name,rate,country_code,country_name,volume,days,subtotal,discount,total,coupon_code,contact,payment_reference,receipt_key,receipt_uploaded_at,receipt_expires_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(id,auth.user.id,product.id,product.name,product.rate,country[0],country[1],volume,days,subtotal,discount,total,code||null,contact,ref,receiptKey,uploadedAt,expiresAt).run();
      } catch (e) {
        await releaseCoupon(env, code);
        await env.CACHE.delete(receiptKey).catch(()=>{});
        throw e;
      }
      return json({ order:{ id,total,status:'pending' }, message:'سفارش ثبت شد و پس از بررسی پرداخت توسط مدیریت پیگیری می‌شود.' }, 201);
    }

    if (path.startsWith('/api/admin/')) {
      const auth = await requireUser(request, env, true); if (auth.error) return auth.error;
      const parts = path.split('/').filter(Boolean);
      const resource = parts[2], id = parts[3];
      if (resource === 'overview' && method === 'GET') {
        const counts = await env.DB.prepare(`SELECT COUNT(*) AS total_orders, SUM(CASE WHEN status='pending' THEN 1 ELSE 0 END) AS pending_orders, SUM(CASE WHEN status='paid' THEN total ELSE 0 END) AS approved_revenue FROM orders`).first();
        const users = await env.DB.prepare("SELECT COUNT(*) AS total_users FROM users WHERE role='customer'").first();
        return json({ stats:{ ...counts, ...users } });
      }
      if (resource === 'orders' && id && parts[4] === 'receipt' && method === 'GET') {
        const order = await env.DB.prepare('SELECT receipt_key,receipt_expires_at FROM orders WHERE id=?').bind(id).first();
        if (!order?.receipt_key) return fail('برای این سفارش رسیدی ثبت نشده است.',404);
        if (order.receipt_expires_at && Number(order.receipt_expires_at) <= Math.floor(Date.now()/1000)) return fail('مهلت نگهداری رسید تمام شده و فایل منقضی شده است.',410);
        const stored = await env.CACHE.getWithMetadata(order.receipt_key,{type:'arrayBuffer'});
        if (!stored?.value) return fail('فایل رسید منقضی شده یا در دسترس نیست.',410);
        const type = ['image/jpeg','image/png','image/webp'].includes(stored.metadata?.contentType) ? stored.metadata.contentType : 'application/octet-stream';
        return new Response(stored.value,{headers:{'content-type':type,'cache-control':'private, no-store, max-age=0','x-content-type-options':'nosniff','content-disposition':'inline; filename="payment-receipt"'}});
      }
      if (resource === 'orders' && method === 'GET') {
        const status = url.searchParams.get('status');
        const query = status && ['pending','paid','rejected','cancelled'].includes(status)
          ? env.DB.prepare('SELECT o.*,u.display_name,u.telegram AS account_telegram FROM orders o JOIN users u ON u.id=o.user_id WHERE o.status=? ORDER BY o.created_at DESC LIMIT 500').bind(status)
          : env.DB.prepare('SELECT o.*,u.display_name,u.telegram AS account_telegram FROM orders o JOIN users u ON u.id=o.user_id ORDER BY o.created_at DESC LIMIT 500');
        const { results=[] } = await query.all(); return json({ orders:results });
      }
      if (resource === 'orders' && id && method === 'PATCH') {
        const b = await body(request);
        if (!['pending','paid','rejected','cancelled'].includes(b.status)) return fail('وضعیت سفارش معتبر نیست.');
        const delivery = String(b.delivery_info||'').trim().slice(0,5000);
        if (b.status==='paid' && !delivery) return fail('برای تأیید و تحویل، ابتدا اطلاعات محصول/سرویس را در بخش تحویل وارد کنید.');
        await env.DB.prepare("UPDATE orders SET status=?,admin_note=?,delivery_info=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").bind(b.status,String(b.admin_note||'').slice(0,500),delivery,id).run();
        return json({ ok:true });
      }
      if (resource === 'products' && method === 'GET') {
        const { results=[] } = await env.DB.prepare('SELECT * FROM products ORDER BY name').all(); return json({ products:results });
      }
      if (resource === 'products' && method === 'POST') {
        const b = await body(request); const pid=String(b.id||'').trim().toLowerCase();
        const name=String(b.name||'').trim().slice(0,80); const rate=Number(b.rate), ping=Number(b.ping||0);
        const description=String(b.description||'').trim().slice(0,500);
        if (!/^[a-z0-9-]{1,40}$/.test(pid) || !name || !Number.isSafeInteger(rate) || rate<0 || !Number.isInteger(ping) || ping<0 || ping>999) return fail('اطلاعات محصول معتبر نیست.');
        await env.DB.prepare('INSERT INTO products(id,name,rate,ping,description,active) VALUES(?,?,?,?,?,1)').bind(pid,name,rate,ping,description).run();
        await cacheDelete(env,'public:products'); return json({ ok:true },201);
      }
      if (resource === 'products' && id && method === 'PATCH') {
        const b=await body(request); const name=String(b.name||'').trim().slice(0,80), rate=Number(b.rate), ping=Number(b.ping||0), description=String(b.description||'').trim().slice(0,500), active=b.active?1:0;
        if (!name || !Number.isSafeInteger(rate) || rate<0 || !Number.isInteger(ping) || ping<0 || ping>999) return fail('اطلاعات محصول معتبر نیست.');
        await env.DB.prepare("UPDATE products SET name=?,rate=?,ping=?,description=?,active=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").bind(name,rate,ping,description,active,id).run();
        await cacheDelete(env,'public:products'); return json({ ok:true });
      }
      if (resource === 'users' && method === 'GET') {
        const { results=[] } = await env.DB.prepare("SELECT id,display_name,telegram,role,created_at FROM users ORDER BY created_at DESC LIMIT 500").all(); return json({ users:results });
      }
      if (resource === 'coupons' && method === 'GET') {
        const { results=[] } = await env.DB.prepare('SELECT * FROM coupons ORDER BY created_at DESC').all(); return json({ coupons:results });
      }
      if (resource === 'coupons' && method === 'POST') {
        const b=await body(request); const code=String(b.code||'').trim().toUpperCase(); const percent=Number(b.percent);
        if (!/^[A-Z0-9_-]{2,32}$/.test(code) || !Number.isInteger(percent) || percent<1 || percent>90) return fail('کد یا درصد تخفیف معتبر نیست.');
        await env.DB.prepare('INSERT INTO coupons(code,percent,active) VALUES(?,?,1)').bind(code,percent).run(); return json({ ok:true },201);
      }
      if (resource === 'coupons' && id && method === 'PATCH') {
        const b=await body(request); await env.DB.prepare('UPDATE coupons SET active=? WHERE code=?').bind(b.active?1:0,id.toUpperCase()).run(); return json({ ok:true });
      }
      if (resource === 'settings' && method === 'GET') {
        const { results=[] } = await env.DB.prepare("SELECT key,value FROM settings WHERE key IN ('card_number','card_holder','support_contact')").all(); return json({ settings:Object.fromEntries(results.map(x=>[x.key,x.value])) });
      }
      if (resource === 'settings' && method === 'PUT') {
        const b=await body(request);
        for (const key of ['card_number','card_holder','support_contact']) if (key in b) await env.DB.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')").bind(key,String(b[key]||'').trim().slice(0,120)).run();
        return json({ ok:true });
      }
      return fail('مسیر مدیریتی پیدا نشد.',404);
    }
    return fail('مسیر API پیدا نشد.',404);
  } catch (e) {
    console.error('API error:', e?.message || e);
    if (e && Number.isInteger(e.status)) return fail(e.message, e.status);
    return fail('خطای داخلی سرور. گزارش خطا را در Cloudflare بررسی کنید.',500);
  }
}

async function createAdminSession(env) {
  const ttl = Number(env.SESSION_TTL_SECONDS || 604800);
  const expiresAt = Math.floor(Date.now()/1000) + ttl;
  const payload = `admin.${expiresAt}`;
  const token = `${payload}.${await hmacHex(env.ADMIN_PASSWORD, payload)}`;
  return json({ user:adminIdentity() }, 200, { 'set-cookie':cookie(token, ttl) });
}

async function createSession(userId, request, env, user) {
  const token = [...crypto.getRandomValues(new Uint8Array(32))].map(x=>x.toString(16).padStart(2,'0')).join('');
  const ttl = Number(env.SESSION_TTL_SECONDS || 604800);
  await env.DB.prepare('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)').bind(await digest(token),userId,Math.floor(Date.now()/1000)+ttl).run();
  const safeUser={ id:user.id,email:user.email,display_name:user.display_name||'',telegram:user.telegram||'',role:user.role };
  return json({ user:safeUser },200,{ 'set-cookie':cookie(token,ttl) });
}
