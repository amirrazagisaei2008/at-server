ALTER TABLE orders ADD COLUMN receipt_key TEXT;
ALTER TABLE orders ADD COLUMN receipt_uploaded_at TEXT;
ALTER TABLE orders ADD COLUMN receipt_expires_at INTEGER;
ALTER TABLE orders ADD COLUMN delivery_info TEXT NOT NULL DEFAULT '';
