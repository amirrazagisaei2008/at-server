import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';

const rl = readline.createInterface({ input, output });
const origin = (process.env.SITE_URL || (await rl.question('آدرس سایت (مثلاً https://your-site.pages.dev): '))).replace(/\/$/, '');
// همان مقداری که به‌عنوان Secret با نام ADMIN_PASSWORD در Cloudflare تنظیم شده است.
// BOOTSTRAP_TOKEN فقط برای سازگاری با اسکریپت قدیمی پذیرفته می‌شود.
const token = process.env.ADMIN_PASSWORD || process.env.BOOTSTRAP_TOKEN || await rl.question('ADMIN_PASSWORD (همان Secret کلادفلر): ');
rl.close();

if (!origin.startsWith('https://') && !origin.startsWith('http://localhost') && !origin.startsWith('http://127.0.0.1')) throw new Error('SITE_URL باید HTTPS باشد؛ برای تست محلی می‌توانید از http://localhost یا http://127.0.0.1 استفاده کنید.');
if (!token || token.length < 12) throw new Error('ADMIN_PASSWORD باید حداقل ۱۲ نویسه باشد.');

const response = await fetch(`${origin}/api/setup/admin`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'authorization': `Bearer ${token}` },
  body: JSON.stringify({})
});
const result = await response.json().catch(()=>({}));
if (!response.ok) { console.error(`ناموفق (${response.status}): ${result.error || 'خطای ناشناخته'}`); process.exit(1); }
console.log(result.message || 'حساب مدیر ایجاد شد.');
