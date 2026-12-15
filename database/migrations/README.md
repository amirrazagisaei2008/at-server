# Migration order

| # | File | Purpose |
|---|------|---------|
| 1 | `0001_init.sql` | Full schema: users, sessions, catalog, cart, orders, receipts, wallet, subscriptions, discounts, settings, activity log |
| 2 | `0002_seed.sql` | Initial categories, 14 countries, 4 products, default settings, `AT10` discount |

Apply locally:

```bash
npm run migrations:local
```

Apply to the remote (production) database `at-server1`:

```bash
npm run migrations:remote
```

Never hand-edit an applied migration — add a new numbered file instead.
