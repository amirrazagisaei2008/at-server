# AT server

فروشگاه ساده برای فروش سرویس‌های گیمینگ/شبکه، ساخته‌شده روی یک Cloudflare Worker با D1 و KV.

- فرانت‌اند و صفحه‌های استاتیک: `public/`
- ورکر (API + تحویل فایل‌های استاتیک): `src/index.js`
- منطق API: `src/api.js`
- Migrationها: `migrations/`

## پیش‌نیازها

- Node.js نسخهٔ ۱۸ یا بالاتر
- حساب Cloudflare با دسترسی به Workers، D1 و KV
- `wrangler` از طریق `npm install`

```bash
npm install
npm run check
```

`npm run check` فقط سینتکس فایل‌های ورکر را بررسی می‌کند؛ جایگزین تست‌های یکپارچه نیست.

## اجرای محلی

```bash
npm run dev
```

این دستور `wrangler dev` را اجرا می‌کند. ورکر هم API را مدیریت می‌کند و فایل‌های `public/` را به‌عنوان static assets سرو می‌کند. برای درخواست‌های غیر API، ورکر فایل را از `public/` برمی‌گرداند؛ برای درخواست‌های API، منطق `src/api.js` اجرا می‌شود.

برای دادهٔ محلی، می‌توانی migrationها را روی D1 محلی اجرا کنی:

```bash
npx wrangler d1 execute DB --local --file migrations/0001_initial.sql
npx wrangler d1 execute DB --local --file migrations/0002_receipts_delivery.sql
npx wrangler d1 execute DB --local --file migrations/0003_telegram_accounts.sql
npx wrangler d1 execute DB --local --file migrations/0004_remove_admin_users.sql
```

برای احراز هویت مدیر در محلی، فایل `.dev.vars` بساز:

```bash
printf 'ADMIN_PASSWORD=ramzaromadhan123\n' > .dev.vars
```

`.dev.vars` را commit نکنی.

## ورود مدیر

هیچ ساخت اولیه‌ای لازم نیست و در دیتابیس هم هیچ کاربر مدیریتی وجود ندارد؛ ورود مدیر فقط با رمز Secret انجام می‌شود:

۱. در Cloudflare، Secret به نام `ADMIN_PASSWORD` را با رمزی حداقل ۱۲ نویسه‌ای تنظیم کن:

```bash
npx wrangler secret put ADMIN_PASSWORD
```

۲. برای محیط تولید، migrationها را روی D1 اعمال کن:

```bash
npx wrangler d1 migrations apply DB --remote
```

۳. صفحهٔ `https://<your-site>/admin.html` را باز کن و همان رمز `ADMIN_PASSWORD` را وارد کن.

در این سیستم نام کاربری جداگانه برای مدیر وجود ندارد؛ رمز مدیر همان Secret است و نشست مدیر با همان رمز امضا می‌شود. هر تغییر در Secret، همهٔ نشست‌های فعال مدیر را بلافاصله باطل می‌کند.

## ثبت‌نام کاربران

کاربر فقط با دو چیز ثبت‌نام می‌کند:

- اسم کاربری دلخواه (۳ تا ۳۲ نویسه؛ حروف، عدد، زیرخط، خط تیره یا فاصله)
- رمز عبور (۱۲ تا ۱۲۸ نویسه)

برای ورود بعدی هم همین اسم کاربری و رمز کافی است؛ ایمیل یا آیدی تلگرام لازم نیست. هر کاربر برای ثبت سفارش باید وارد شود؛ اطلاعات تحویل پس از تأیید مدیر در بخش «سفارش‌های من» همان حساب نمایش داده می‌شود.

## deploy

```bash
npm run deploy
```

این دستور `wrangler deploy` را اجرا می‌کند و ورکر را به‌همراه فایل‌های `public/` منتشر می‌کند. اگر D1/KV را با نام‌های جدید ساختی، برای استفاده از این دستور باید `database_id` و `id` را در `wrangler.toml` با ID همان منابع عوض کنی؛ در غیر این صورت Bindingها را از داشبورد Workers تنظیم کن. برای استقرار از داشبورد Cloudflare هم می‌توانی از **Workers → Create Worker → Deploy from GitHub** استفاده کنی؛ در این حالت ورکر از ریپو می‌آید و فایل‌های استاتیک هم از `public/` سرو می‌شن.

پیش از اولین deploy:

- migrationها روی D1 تولید اجرا شده باشن.
- bindingهای `DB` و `CACHE` به D1 و KV واقعی وصل باشن.
- Secret `ADMIN_PASSWORD` تنظیم شده باشه.

## نکات مهم

- `ADMIN_PASSWORD` را حذف نکنی؛ برای ورود روزانهٔ مدیر لازم است.
- هر تغییر در Secret، همهٔ نشست‌های فعال مدیر را بلافاصله باطل می‌کند.
- رسیدها در KV با انقضای ۷ روز ذخیره می‌شوند و پس از آن از API مدیریت قابل دریافت نیستند.
- اگر تغییر یک محصول را در پنل اعمال کنی، کش محصولات عمومی هم باطل می‌شود.
