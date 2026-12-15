CREATE UNIQUE INDEX IF NOT EXISTS idx_users_customer_telegram ON users(telegram) WHERE role='customer' AND telegram<>'';
