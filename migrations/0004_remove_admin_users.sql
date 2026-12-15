-- ورود مدیر دیگر به کاربر دیتابیسی نیاز ندارد؛ فقط با Secret با نام ADMIN_PASSWORD انجام می‌شود.
-- کاربرهای مدیر قدیمی و نشست‌هایشان را حذف کن تا هیچ حساب مدیریتی در دیتابیس باقی نماند.
DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE role='admin');
DELETE FROM users WHERE role='admin';
