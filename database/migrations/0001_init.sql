-- AT server — Cloudflare D1 (at-server1) : initial schema
-- Every important shop record lives here. KV is only a cache.

PRAGMA foreign_keys = ON;

-- ==================== Users & sessions ====================
CREATE TABLE IF NOT EXISTS users (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  email           TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  password_hash   TEXT    NOT NULL,
  name            TEXT    NOT NULL DEFAULT '',
  phone           TEXT    NOT NULL DEFAULT '',
  role            TEXT    NOT NULL DEFAULT 'customer' CHECK (role IN ('customer','staff','admin')),
  status          TEXT    NOT NULL DEFAULT 'active'   CHECK (status IN ('active','suspended')),
  email_verified  INTEGER NOT NULL DEFAULT 0,
  totp_secret     TEXT    NOT NULL DEFAULT '',
  created_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_login_at   TEXT
);
CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);

CREATE TABLE IF NOT EXISTS sessions (
  id           TEXT    PRIMARY KEY,          -- sha256(token) hex
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf_token   TEXT    NOT NULL,
  ip           TEXT    NOT NULL DEFAULT '',
  user_agent   TEXT    NOT NULL DEFAULT '',
  created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at   TEXT    NOT NULL,
  last_seen_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS password_resets (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  TEXT    NOT NULL UNIQUE,
  expires_at  TEXT    NOT NULL,
  used        INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_password_resets_user ON password_resets(user_id);

-- ==================== Catalog ====================
CREATE TABLE IF NOT EXISTS categories (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  slug        TEXT    NOT NULL UNIQUE,
  name_fa     TEXT    NOT NULL,
  name_en     TEXT    NOT NULL DEFAULT '',
  description TEXT    NOT NULL DEFAULT '',
  icon        TEXT    NOT NULL DEFAULT '',
  sort_order  INTEGER NOT NULL DEFAULT 0,
  active      INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS countries (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  slug        TEXT    NOT NULL UNIQUE,
  name_fa     TEXT    NOT NULL,
  name_en     TEXT    NOT NULL DEFAULT '',
  note        TEXT    NOT NULL DEFAULT '',
  flag        TEXT    NOT NULL DEFAULT '',
  active      INTEGER NOT NULL DEFAULT 1,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS products (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  slug            TEXT    NOT NULL UNIQUE,
  name_fa         TEXT    NOT NULL,
  name_en         TEXT    NOT NULL DEFAULT '',
  description     TEXT    NOT NULL DEFAULT '',
  category_id     INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  image           TEXT    NOT NULL DEFAULT '',   -- data URL (validated upload) or https URL
  rate_per_gb     INTEGER NOT NULL DEFAULT 0,    -- تومان per GB (server-side pricing)
  min_volume      INTEGER NOT NULL DEFAULT 5,
  max_volume      INTEGER NOT NULL DEFAULT 1000,
  min_days        INTEGER NOT NULL DEFAULT 1,
  max_days        INTEGER NOT NULL DEFAULT 90,
  duration_days   INTEGER NOT NULL DEFAULT 30,   -- default duration
  stock_status    TEXT    NOT NULL DEFAULT 'available' CHECK (stock_status IN ('available','out_of_stock','disabled')),
  is_featured     INTEGER NOT NULL DEFAULT 0,
  delivery_type   TEXT    NOT NULL DEFAULT 'manual' CHECK (delivery_type IN ('manual','api')),
  api_config      TEXT    NOT NULL DEFAULT '',   -- reserved for a real provider API (JSON). Empty = manual delivery only.
  has_live_stats  INTEGER NOT NULL DEFAULT 0,    -- only 1 when a real monitoring source exists
  sort_order      INTEGER NOT NULL DEFAULT 0,
  active          INTEGER NOT NULL DEFAULT 1,
  created_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_products_category ON products(category_id);
CREATE INDEX IF NOT EXISTS idx_products_active ON products(active, sort_order);

CREATE TABLE IF NOT EXISTS product_countries (
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  country_id INTEGER NOT NULL REFERENCES countries(id) ON DELETE CASCADE,
  PRIMARY KEY (product_id, country_id)
);

-- ==================== Cart ====================
CREATE TABLE IF NOT EXISTS carts (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  updated_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS cart_items (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  cart_id      INTEGER NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
  product_id   INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  country_id   INTEGER NOT NULL REFERENCES countries(id) ON DELETE CASCADE,
  volume_gb    INTEGER NOT NULL,
  duration_days INTEGER NOT NULL,
  quantity     INTEGER NOT NULL DEFAULT 1 CHECK (quantity > 0),
  unit_price   INTEGER NOT NULL DEFAULT 0,  -- snapshot, recomputed server-side
  discount_code TEXT   NOT NULL DEFAULT '',
  created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_cart_items_cart ON cart_items(cart_id);

-- ==================== Orders ====================
CREATE TABLE IF NOT EXISTS orders (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  order_no          TEXT    NOT NULL UNIQUE,
  user_id           INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  customer_note     TEXT    NOT NULL DEFAULT '',
  contact           TEXT    NOT NULL DEFAULT '',
  currency          TEXT    NOT NULL DEFAULT 'IRR',
  subtotal          INTEGER NOT NULL DEFAULT 0,
  discount_amount   INTEGER NOT NULL DEFAULT 0,
  total             INTEGER NOT NULL DEFAULT 0,
  payment_method    TEXT    NOT NULL DEFAULT 'card' CHECK (payment_method IN ('wallet','card','gateway')),
  status            TEXT    NOT NULL DEFAULT 'pending_payment'
                    CHECK (status IN ('pending_payment','awaiting_review','paid','active','completed','rejected','cancelled','refunded')),
  payment_status    TEXT    NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid','pending','paid','rejected','refunded')),
  discount_code     TEXT    NOT NULL DEFAULT '',
  reject_reason     TEXT    NOT NULL DEFAULT '',
  invoice_number    TEXT    NOT NULL DEFAULT '',
  created_at        TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at        TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  paid_at           TEXT,
  delivered_at      TEXT
);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status, created_at);

CREATE TABLE IF NOT EXISTS order_items (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id       INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id     INTEGER REFERENCES products(id) ON DELETE SET NULL,
  country_id     INTEGER REFERENCES countries(id) ON DELETE SET NULL,
  product_name   TEXT    NOT NULL,
  country_name   TEXT    NOT NULL DEFAULT '',
  volume_gb      INTEGER NOT NULL,
  duration_days  INTEGER NOT NULL,
  quantity       INTEGER NOT NULL DEFAULT 1,
  unit_price     INTEGER NOT NULL DEFAULT 0,
  line_total     INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);

-- ==================== Payments / receipts ====================
CREATE TABLE IF NOT EXISTS receipts (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  receipt_no     TEXT    NOT NULL UNIQUE,
  order_id       INTEGER REFERENCES orders(id) ON DELETE CASCADE,
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount         INTEGER NOT NULL,
  method         TEXT    NOT NULL DEFAULT 'card' CHECK (method IN ('card','gateway')),
  tracking_no    TEXT    NOT NULL DEFAULT '',
  card_last4     TEXT    NOT NULL DEFAULT '',
  image          TEXT    NOT NULL DEFAULT '',  -- data URL of the uploaded slip (validated)
  status         TEXT    NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  admin_note     TEXT    NOT NULL DEFAULT '',
  reviewed_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at    TEXT,
  created_at     TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at     TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_receipts_status ON receipts(status, created_at);
CREATE INDEX IF NOT EXISTS idx_receipts_user ON receipts(user_id, created_at);

-- ==================== Wallet ====================
CREATE TABLE IF NOT EXISTS wallets (
  user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  balance    INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0),
  updated_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS wallet_transactions (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  order_id        INTEGER REFERENCES orders(id) ON DELETE SET NULL,
  receipt_id      INTEGER REFERENCES receipts(id) ON DELETE SET NULL,
  direction       TEXT    NOT NULL CHECK (direction IN ('credit','debit')),
  amount          INTEGER NOT NULL CHECK (amount > 0),
  balance_after   INTEGER NOT NULL,
  type            TEXT    NOT NULL CHECK (type IN ('topup','purchase','refund','adjustment','bonus')),
  description     TEXT    NOT NULL DEFAULT '',
  reference       TEXT    NOT NULL DEFAULT '',
  created_by      INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_wtx_user ON wallet_transactions(user_id, created_at);

-- ==================== Subscriptions (delivered services) ====================
CREATE TABLE IF NOT EXISTS subscriptions (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  order_id      INTEGER REFERENCES orders(id) ON DELETE SET NULL,
  product_id    INTEGER REFERENCES products(id) ON DELETE SET NULL,
  product_name  TEXT    NOT NULL,
  country_name  TEXT    NOT NULL DEFAULT '',
  volume_gb     INTEGER NOT NULL,
  duration_days INTEGER NOT NULL,
  status        TEXT    NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','expired','cancelled')),
  config_text   TEXT    NOT NULL DEFAULT '',
  config_file_name TEXT NOT NULL DEFAULT '',
  config_file_data TEXT NOT NULL DEFAULT '', -- data URL, delivered by admin
  start_at      TEXT,
  end_at        TEXT,
  created_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_subs_user ON subscriptions(user_id, status);
CREATE INDEX IF NOT EXISTS idx_subs_end ON subscriptions(end_at);

-- ==================== Discount codes ====================
CREATE TABLE IF NOT EXISTS discount_codes (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  code          TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  type          TEXT    NOT NULL DEFAULT 'percent' CHECK (type IN ('percent','fixed')),
  value         INTEGER NOT NULL,
  max_uses      INTEGER NOT NULL DEFAULT 0,   -- 0 = unlimited
  used_count    INTEGER NOT NULL DEFAULT 0,
  min_amount    INTEGER NOT NULL DEFAULT 0,
  expires_at    TEXT,
  active        INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- ==================== Settings ====================
CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- ==================== Activity log ====================
CREATE TABLE IF NOT EXISTS activity_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  actor_email TEXT    NOT NULL DEFAULT '',
  action      TEXT    NOT NULL,
  entity      TEXT    NOT NULL DEFAULT '',
  entity_id   TEXT    NOT NULL DEFAULT '',
  detail      TEXT    NOT NULL DEFAULT '',
  ip          TEXT    NOT NULL DEFAULT '',
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_activity_created ON activity_log(created_at);
CREATE INDEX IF NOT EXISTS idx_activity_actor ON activity_log(actor_id);

-- ==================== Schema migrations bookkeeping ====================
CREATE TABLE IF NOT EXISTS schema_migrations (
  name       TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
