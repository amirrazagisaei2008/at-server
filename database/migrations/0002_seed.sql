-- Seed data: categories, countries, products (same initial set as the approved HTML),
-- default settings and one permanent 10% discount code.
-- All of it is editable from the admin panel; nothing here is a "fake" sale or fake metric.

INSERT OR IGNORE INTO categories (slug, name_fa, name_en, description, icon, sort_order, active) VALUES
  ('dns-ultra', 'Dns ultra',  'Dns ultra',  'سرویس DNS اختصاصی الترا برای کاهش پینگ و رفع تحریم بازی‌های آنلاین', 'dns',  1, 1),
  ('wireguard', 'WireGuard',  'WireGuard',  'تونل پرسرعت وایرگارد ویژه گیمینگ و کاهش پکت‌لاس',                  'vpn',  2, 1),
  ('host',      'HOST',       'HOST',       'میزبانی پرسرعت و ضد DDoS مخصوص گیم سرور و کلن‌ها',                 'host', 3, 1),
  ('2000',      '2000',       '2000',       'سرویس اقتصادی و پایدار 2000 مناسب کنسول و موبایل',                 'econ', 4, 1);

INSERT OR IGNORE INTO countries (slug, name_fa, name_en, note, flag, sort_order, active) VALUES
  ('de','آلمان','Germany','فرانکفورت - Gaming Pro','🇩🇪',1,1),
  ('ae','امارات','UAE','دبی - پینگ پایین خاورمیانه','🇦🇪',2,1),
  ('tr','ترکیه','Turkey','استانبول - مناسب Valorant','🇹🇷',3,1),
  ('cn','چین','China','هنگ‌کنگ / شانگهای','🇨🇳',4,1),
  ('gb','انگلیس','UK','لندن - مسیر مستقیم','🇬🇧',5,1),
  ('sa','عربستان','Saudi Arabia','ریاض - سرورهای خاورمیانه','🇸🇦',6,1),
  ('us','آمریکا','USA','نیویورک / ویرجینیا','🇺🇸',7,1),
  ('jp','ژاپن','Japan','توکیو - سرورهای آسیا','🇯🇵',8,1),
  ('om','عمان','Oman','مسقط - مسیر فیبر نوری','🇴🇲',9,1),
  ('se','سوئد','Sweden','استکهلم - اسکاندیناوی','🇸🇪',10,1),
  ('ca','کانادا','Canada','تورنتو - آمریکای شمالی','🇨🇦',11,1),
  ('no','نروژ','Norway','اسلو - نوردیک','🇳🇴',12,1),
  ('dk','دانمارک','Denmark','کپنهاگ - اروپای شمالی','🇩🇰',13,1),
  ('br','برزیل','Brazil','سائوپائولو - آمریکای جنوبی','🇧🇷',14,1);

-- Products (prices are per-GB rates; final price is always calculated on the server)
INSERT OR IGNORE INTO products
  (slug, name_fa, name_en, description, category_id, image, rate_per_gb, min_volume, max_volume, min_days, max_days, duration_days, stock_status, is_featured, sort_order, active)
SELECT 'dns-ultra', 'Dns ultra', 'Dns ultra',
       'سرویس DNS اختصاصی الترا برای کاهش پینگ و رفع تحریم بازی‌های آنلاین با پورت ۱۰ گیگابیت',
       id, '', 10000, 5, 1000, 1, 90, 30, 'available', 1, 1, 1
FROM categories WHERE slug = 'dns-ultra';

INSERT OR IGNORE INTO products
  (slug, name_fa, name_en, description, category_id, image, rate_per_gb, min_volume, max_volume, min_days, max_days, duration_days, stock_status, is_featured, sort_order, active)
SELECT 'wireguard', 'WireGuard', 'WireGuard',
       'تونل پرسرعت وایرگارد ویژه گیمینگ و کاهش پکت‌لاس با مسیریابی مستقیم',
       id, '', 8000, 5, 1000, 1, 90, 30, 'available', 1, 2, 1
FROM categories WHERE slug = 'wireguard';

INSERT OR IGNORE INTO products
  (slug, name_fa, name_en, description, category_id, image, rate_per_gb, min_volume, max_volume, min_days, max_days, duration_days, stock_status, is_featured, sort_order, active)
SELECT 'host', 'HOST', 'HOST',
       'میزبانی پرسرعت و ضد DDoS مخصوص گیم سرور و کلن‌ها با پورت ۱۰ گیگابیت',
       id, '', 7000, 5, 1000, 1, 90, 30, 'available', 1, 3, 1
FROM categories WHERE slug = 'host';

INSERT OR IGNORE INTO products
  (slug, name_fa, name_en, description, category_id, image, rate_per_gb, min_volume, max_volume, min_days, max_days, duration_days, stock_status, is_featured, sort_order, active)
SELECT '2000', '2000', '2000',
       'سرویس اقتصادی و پایدار 2000 مناسب کنسول و موبایل بدون افت سرعت',
       id, '', 6500, 5, 1000, 1, 90, 30, 'available', 1, 4, 1
FROM categories WHERE slug = '2000';

-- Every product is orderable in every country until the admin restricts it.
INSERT OR IGNORE INTO product_countries (product_id, country_id)
SELECT p.id, c.id FROM products p CROSS JOIN countries c;

INSERT OR IGNORE INTO settings (key, value) VALUES
  ('store_name', 'AT server'),
  ('store_tagline', 'فروشگاه سرور و VPN'),
  ('store_description', 'AT server — فروش سرویس‌های Dns ultra، WireGuard، HOST و 2000 با انتخاب کشور، حجم و مدت اعتبار دلخواه.'),
  ('contact_email', ''),
  ('contact_phone', ''),
  ('telegram', ''),
  ('instagram', ''),
  ('card_number', ''),
  ('card_holder', ''),
  ('bank_name', ''),
  ('min_topup_toman', '10000'),
  ('max_topup_toman', '50000000'),
  ('wallet_enabled', '1'),
  ('card_payment_enabled', '1'),
  ('gateway_enabled', '0'),
  ('gateway_name', ''),
  ('gateway_merchant_id', ''),
  ('gateway_docs', 'بدون درگاه آنلاین فعال. اتصال درگاه فقط پس از ورود API واقعی ارائه‌دهنده فعال می‌شود.'),
  ('maintenance_mode', '0'),
  ('announcement', ''),
  ('delivery_note', 'پس از تأیید پرداخت، اطلاعات سرویس توسط تیم پشتیبانی ثبت و در همین پنل ارائه می‌شود.');

INSERT OR IGNORE INTO discount_codes (code, type, value, max_uses, min_amount, active) VALUES
  ('AT10', 'percent', 10, 0, 0, 1);
