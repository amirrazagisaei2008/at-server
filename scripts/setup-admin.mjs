import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
const rl = readline.createInterface({ input, output });
const origin = (process.env.SITE_URL || (await rl.question('آدرس سایت (مثلاً https://your-site.pages.dev): '))).replace(/\/$/, '');
const token = process.env.BOOTSTRAP_TOKEN || await rl.question('BOOTSTRAP_TOKEN (همان Secret کلادفلر): ');
const email = await rl.question('ایمیل مدیر: ');
const password = await rl.question('رمز مدیر (حداقل ۱۲ نویسه): ');
const display_name = await rl.question('نام نمایشی مدیر (اختیاری): ');
rl.close();
if (!origin.startsWith('https://') && !origin.startsWith('http://localhost')) throw new Error('SITE_URL باید HTTPS باشد.');
const response = await fetch(`${origin}/api/setup/admin`, {
  method: 'POST',
  headers: { 'content-type':'application/json', 'authorization':`Bearer ${token}` },
  body: JSON.stringify({ email, password, display_name })
});
const result = await response.json().catch(()=>({}));
if (!response.ok) { console.error(`ناموفق (${response.status}): ${result.error || 'خطای ناشناخته'}`); process.exit(1); }
console.log(result.message || 'حساب مدیر ایجاد شد.');
