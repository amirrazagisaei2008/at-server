# AT server

فروشگاه ساده برای فروش سرویس‌های گیمینگ/شبکه، ساخته‌شده روی Cloudflare Pages با Pages Functions، D1 و KV.

- فرانت‌اند: `public/index.html`
- پنل مدیریت: `public/admin.html`
- راه‌اندازی اولیه مدیر: `public/setup-admin.html`
- API: `functions/api/[[path]].js`
- Migrationها: `migrations/`

## پیش‌نیازها

- Node.js نسخهٔ ۱۸ یا بالاتر
- حساب Cloudflare با دسترسی به Pages، D1 و KV
- `wrangler` از طریق `npm install`

```bash
npm install
npm run check
```

`npm run check` فقط سینتکس فایل API را بررسی می‌کند؛ جایگزین تست‌های یکپارچه نیست.

## اجرای محلی

```bash
npm run dev
```

این دستور `wrangler pages dev public` را اجرا می‌کند. توجه کنید تابع‌ها باید در ریشهٔ پروژه، یعنی `functions/`، باشند؛ نه داخل `public/`. اگر پوشه را به `function/` برگردانید، Wrangler فقط فایل‌های استاتیک را سرو می‌کند و API در دسترس نمی‌آید.

برای دادهٔ محلی، می‌توانید migrationها را روی D1 محلی اجرا کنید:

```bash
mkdir -p .wrangler
npx wrangler d1 execute DB --local --file migrations/0001_initial.sql
npx wrangler d1 execute DB --local --file migrations/0002_receipts_delivery.sql
npx wrangler d1 execute DB --local --file migrations/0003_telegram_accounts.sql
```

برای احراز هویت مدیر در محلی، فایل `.dev.vars` را بسازید:

```bash
printf 'ADMIN_PASSWORD=ramzaromadhan123\n' > .dev.vars
```

`.dev.vars` را commit نکنید.

## ساخت اولین مدیر

۱. در Cloudflare، Secret به نام `ADMIN_PASSWORD` را با رمزی حداقل ۱۲ نویسه‌ای تنظیم کنید.
۲. برای محیط تولید، migrationها را روی D1 اعمال کنید:

```bash
npx wrangler d1 migrations apply DB --remote
```

۳. صفحهٔ `https://<your-site>/setup-admin.html` را باز کنید و همان رمز `ADMIN_PASSWORD` را وارد کنید.
۴. با همان رمز از `https://<your-site>/admin.html` وارد پنل مدیریت شوید.

در این سیستم نام کاربری جداگانه برای مدیر وجود ندارد؛ رمز مدیر همان Secret است. بعد از ساخت اولین مدیر، صفحهٔ `setup-admin.html` را می‌توانید حذف کنید.

می‌توانید به‌جای صفحهٔ راه‌اندازی، از اسکریپت استفاده کنید:

```bash
SITE_URL=https://<your-site> ADMIN_PASSWORD='ramzaromadhan123' node scripts/setup-admin.mjs
```

## ثبت‌نام کاربران

کاربر فقط با دو چیز ثبت‌نام می‌کند:

- آیدی تلگرام (مثلاً `@username`)
- رمز عبور (۱۲ تا ۱۲۸ نویسه)

ایمیل لازم نیست و در رابط کاربر نمایش داده نمی‌شود. هر کاربر برای ثبت سفارش باید وارد شود؛ اطلاعات تحویل به آیدی تلگرام همان حساب گره خورده و از فرم سفارش جداگانه دریافت نمی‌شود.

## deploy

```bash
npm run deploy
```

این دستور `wrangler pages deploy public` است. پیش از deploy اول، migrationها را روی D1 تولید اجرا کنید و مطمئن شوید bindingهای `DB` و `CACHE` در داشبورد Pages یا `wrangler.toml` تنظیم شده‌اند.

## نکات مهم

- `ADMIN_PASSWORD` را حذف نکنید؛ برای ورود روزانهٔ مدیر لازم است.
- هر تغییر در Secret، برای ورود مدیر بلافاصله اعمال می‌شود.
- رسیدها در KV با انقضای ۷ روز ذخیره می‌شوند و پس از آن از API مدیریت قابل دریافت نیستند.
- اگر تغییر یک محصول را در پنل اعمال می‌کنید، کش محصولات عمومی هم باطل می‌شود.
