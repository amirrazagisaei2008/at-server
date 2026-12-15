# AT server — فروشگاه اینترنتی سرور و VPN گیمینگ

فروشگاه کامل و واقعی روی زیرساخت **رایگان Cloudflare**:

| لایه | سرویس | جزئیات |
|------|--------|--------|
| کد/انتشار | GitHub + GitHub Actions | با هر push به `main` به‌صورت خودکار deploy می‌شود |
| بک‌اند | Cloudflare Workers | API + سرویس فایل‌های استاتیک (Workers Static Assets) |
| دیتابیس | Cloudflare D1 | نام `at-server1` — شناسه `41f833…16f0` — binding: `DB` |
| کش | Cloudflare KV | نام‌فضه `at-server` — شناسه `42b391…4b1` — binding: `AT_KV` |
| پرداخت | کارت به کارت + کیف پول | درگاه آنلاین فقط به‌صورت «قابل توسعه» و بدون شبیه‌سازی پرداخت |

> هیچ هاست پولی، VPS، دیتابیس خارجی یا سرویس اشتراکی استفاده نشده است.

## ساختار پروژه

```
src/
  index.js              # نقطه ورود Worker (روت، امنیت، SEO، assets)
  lib/                  # router، db، cache(KV)، rate-limit، security، validate، settings، catalog
  middleware/           # rate-limit مسیرمحور
  routes/               # auth / user / store / cart / admin
  services/             # pricing، wallet، cart، orders، subscriptions، stats
database/migrations/    # 0001_init.sql (اسکیمای کامل) + 0002_seed.sql (داده اولیه)
public/
  index.html            # فروشگاه (ظاهر حفظ‌شده از Atserver.html)
  admin.html            # پنل مدیریت در مسیر /admin
  assets/               # styles.css (CSS اصلی + استایل بخش‌های جدید)، app.js، core.js، admin.js
wrangler.toml           # پیکربندی D1، KV و Assets
.github/workflows/      # انتشار خودکار
```

**چرا این ساختار؟** کد به `lib` (زیرساخت)، `routes` (HTTP) و `services` (منطق کسب‌وکار) جدا شده تا
منطق مالی (`services/*`) بدون وابستگی به HTTP قابل تست و توسعه باشد، و `public/` مستقل از بک‌اند
توسط Workers Static Assets سرو شود.

## راه‌اندازی محلی

```bash
npm install
npm run migrations:local     # ساخت جداول در D1 محلی
cp .dev.vars.example .dev.vars   # مقادیر توسعه (هرگز کامیت نشود)
npm run dev                  # http://127.0.0.1:8787
```

## انتشار روی Cloudflare

### ۱) اتصال مخزن به Cloudflare (دو روش)

**روش الف — GitHub Actions (پیشنهادی):**
1. در Cloudflare Dashboard → Workers & Pages → `at-server` → Settings → **Bindings** مطمئن شوید
   D1 (`DB`) و KV (`AT_KV`) متصل‌اند (در `wrangler.toml` هم ثبت شده‌اند).
2. یک **API Token** با دسترسی `Cloudflare Workers Edit` و `D1 Edit` بسازید.
3. در مخزن GitHub → Settings → Secrets and variables → Actions → Secrets:
   - `CLOUDFLARE_API_TOKEN`
   - `CLOUDFLARE_ACCOUNT_ID`
4. از این پس هر push به `main` خودکار migrate + deploy می‌کند.

**روش ب — Wrangler محلی:**

```bash
npx wrangler login
npm run migrations:remote
npm run deploy
```

### ۲) متغیرهای محیطی (سری — هرگز در GitHub)

```bash
npx wrangler secret put SESSION_SECRET      # یک رشته تصادفی بلند
npx wrangler secret put ADMIN_EMAIL         # ایمیل مدیر ارشد
npx wrangler secret put ADMIN_PASSWORD      # رمز عبور قوی مدیر
```

اگر `ADMIN_EMAIL`/`ADMIN_PASSWORD` ست شوند، اولین بار که `/api/admin/bootstrap` صدا زده شود
حساب مدیر به‌صورت خودکار ساخته می‌شود. در غیر این صورت فرم «ساخت اولین مدیر» در `/admin`
فقط تا زمانی که هیچ مدیری وجود ندارد باز است.

### ۳) دامنه

فعلاً از دامنه رایگان `*.workers.dev` استفاده می‌شود؛ برای دامنه اختصاصی کافی است
روی همان Worker دامنه را اضافه کنید و `SHOPSITE_URL` را در `wrangler.toml` به‌روز کنید.

## دیتابیس D1

- نام: `at-server1` — شناسه: `41f83d30-6a60-4a33-a2f4-a91425ef16f0` — binding: `DB`
- جداول: `users, sessions, password_resets, categories, countries, products, product_countries,
  carts, cart_items, orders, order_items, receipts, wallets, wallet_transactions,
  subscriptions, discount_codes, settings, activity_log, schema_migrations`
- اعمال مهاجرت‌ها:
  ```bash
  npm run migrations:local
  npm run migrations:remote
  ```

## KV

- نام‌فضه: `at-server` — شناسه: `42b3915256344ec082acbe5f99eca4b1` — binding: `AT_KV`
- فقط برای **کش** (کاتالوگ/تنظیمات) و **محدودسازی نرخ درخواست** استفاده می‌شود.
- موجودی کیف پول، سفارش‌ها و رسیدها **هرگز** در KV ذخیره نمی‌شوند؛ منبع حقیقت D1 است.

## جریان خرید و پرداخت

1. مشتری محصول، حجم (۵ تا ۱۰۰۰ گیگ) و مدت (۱ تا ۹۰ روز) را انتخاب می‌کند. (انتخاب کشور حذف شده است.)
2. قیمت فقط در سرور محاسبه می‌شود (`services/pricing.js`) — دستکاری قیمت در مرورگر بی‌اثر است.
3. **کیف پول**: موجودی به‌صورت اتمیک کم می‌شود (UPDATE با شرط `balance + ? >= 0`) و سفارش `paid` می‌شود.
4. **کارت به کارت**: سفارش `pending_payment` + رسید `pending` ثبت می‌شود؛ مشتری تصویر رسید و
   شماره پیگیری را می‌فرستد؛ فقط **تأیید مدیر** پرداخت را `paid` می‌کند.
5. **تحویل**: مدیر متن کانفیگ/فایل را ثبت می‌کند → اشتراک `active` با تاریخ شروع/پایان.
6. **درگاه آنلاین**: بدون API واقعی ارائه‌دهنده، غیرفعال است و پرداخت موفق شبیه‌سازی نمی‌شود.

## پنل مدیریت (`/admin`)

- ورود جداگانه (`login-admin`)؛ دانستن آدرس `/admin` به‌تنهایی هیچ دسترسی نمی‌دهد.
- نشست با کوکی `HttpOnly + Secure + SameSite` و محافظت CSRF روی تمام درخواست‌های تغییردهنده.
- نقش‌ها: `customer` / `staff` / `admin` — تغییر نقش فقط توسط `admin`.
- بخش‌ها: داشبورد آمار فروش، سفارش‌ها (تأیید/رد/تحویل)، رسیدها، محصولات، دسته‌بندی‌ها،
  اشتراک‌ها، کاربران، کیف پول‌ها، تراکنش‌ها، کدهای تخفیف، گزارش + خروجی CSV/JSON،
  تنظیمات فروشگاه (شماره کارت و…)، گزارش فعالیت مدیران.

## امنیت

- رمز عبور: **PBKDF2-SHA256** با ۱۵۰٬۰۰۰ تکرار و salt تصادفی (WebCrypto).
- نشست: توکن ۳۲ بایتی؛ در دیتابیس فقط `sha256(token)` ذخیره می‌شود.
- کوکی: `HttpOnly; Secure; SameSite=Lax` — هیچ اطلاعات حساس در LocalStorage نیست.
- CSRF: توکن دو-سر-کوکی روی تمام `POST/PUT/PATCH/DELETE`.
- SQL: فقط parameterized query از طریق `src/lib/db.js`.
- Rate limit: سخت‌گیرانه روی `login/register/recover/upload` و سقف عمومی روی بقیه مسیرها.
- آپلود: فقط PNG/JPEG/WebP/GIF با sniffing بایت‌های جادویی و سقف ۱.۵MB (SVG رد می‌شود).
- جلوگیری از ثبت سفارش/پرداخت تکراری: شرط‌های UPDATE وضعیت (`WHERE status = 'pending_…'`).
- رعایت «بدون داده ساختگی»: بدون پینگ/آپتایم/تحویل آنی بی‌منبع، بدون موجودی اولیه،
  بدون شماره کارت نمونه، بدون رسید/سفارش/اشتراک فیک.

## سئو

- `<title>` و متا-توضیحات اختصاصی، Open Graph، JSON-LD نوع `Store`
- `robots.txt` (با `Disallow: /admin`) و `sitemap.xml` پویا
- کش مناسب برای Assets (`immutable` برای `/assets/*`) و کاتالوگ در KV

## تست سریع بعد از deploy

```bash
curl https://<worker>/api/health
curl https://<worker>/api/meta
curl https://<worker>/api/store/homepage
```
