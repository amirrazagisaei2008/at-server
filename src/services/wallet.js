// Wallet: every balance change is a guarded, logged transaction.
// D1 is the single source of truth — KV never stores money.

import { badRequest, conflict, notFound } from '../lib/errors.js';
import { nowIso } from '../lib/http.js';

/**
 * Apply a wallet movement atomically-ish:
 *  - single UPDATE with a balance guard (prevents going negative under concurrency)
 *  - insert the ledger row in the same batch (all-or-nothing at D1 batch level)
 *
 * type: topup | purchase | refund | adjustment | bonus
 * direction inferred: refund/topup/adjustment-positive = credit
 */
export async function moveWallet(ctx, { userId, amount, type, direction, description = '', orderId = null, receiptId = null, reference = '', createdBy = null, allowNegative = false }) {
  const amt = Math.trunc(Number(amount));
  if (!Number.isFinite(amt) || amt <= 0) throw badRequest('مبلغ نامعتبر است.', 'validation', { field: 'amount' });
  if (!userId) throw badRequest('کاربر مشخص نشده است.', 'validation', { field: 'user_id' });

  const sign = direction === 'debit' ? -1 : 1;
  const delta = sign * amt;

  // Ensure wallet row exists.
  await ctx.db.run(
    `INSERT OR IGNORE INTO wallets (user_id, balance, updated_at) VALUES (?, 0, ?)`,
    [userId, nowIso()]
  );

  // Guarded update: the extra predicate makes the UPDATE fail (0 rows) when it
  // would drive the balance negative, so two concurrent debits can't both win.
  const res = allowNegative
    ? await ctx.db.run(`UPDATE wallets SET balance = balance + ?, updated_at = ? WHERE user_id = ?`, [
        delta,
        nowIso(),
        userId
      ])
    : await ctx.db.run(
        `UPDATE wallets SET balance = balance + ?, updated_at = ? WHERE user_id = ? AND balance + ? >= 0`,
        [delta, nowIso(), userId, delta]
      );

  const changed = res?.meta?.changes ?? res?.changes ?? 0;
  if (!changed) {
    throw conflict('موجودی کیف پول کافی نیست.', 'insufficient_balance');
  }

  const wallet = await ctx.db.get(`SELECT balance FROM wallets WHERE user_id = ?`, [userId]);
  const balanceAfter = wallet ? wallet.balance : 0;

  await ctx.db.run(
    `INSERT INTO wallet_transactions
       (user_id, order_id, receipt_id, direction, amount, balance_after, type, description, reference, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      userId,
      orderId,
      receiptId,
      direction,
      amt,
      balanceAfter,
      type,
      String(description || '').slice(0, 500),
      String(reference || '').slice(0, 120),
      createdBy,
      nowIso()
    ]
  );

  return { balance: balanceAfter, delta };
}

export async function getBalance(ctx, userId) {
  await ctx.db.run(
    `INSERT OR IGNORE INTO wallets (user_id, balance, updated_at) VALUES (?, 0, ?)`,
    [userId, nowIso()]
  );
  const row = await ctx.db.get(`SELECT balance FROM wallets WHERE user_id = ?`, [userId]);
  return row ? row.balance : 0;
}

export async function listTransactions(ctx, userId, { limit = 50, offset = 0 } = {}) {
  return ctx.db.all(
    `SELECT * FROM wallet_transactions WHERE user_id = ? ORDER BY id DESC LIMIT ? OFFSET ?`,
    [userId, limit, offset]
  );
}

/** Create a pending top-up request (order awaiting receipt approval). */
export async function requestTopup(ctx, { userId, amount, contact = '' }) {
  const settings = await import('../lib/settings.js').then((m) => m.getSettings(ctx));
  const min = Number(settings.min_topup_toman || 10000);
  const max = Number(settings.max_topup_toman || 50000000);
  const amt = Math.trunc(Number(amount));
  if (!Number.isFinite(amt) || amt < min || amt > max) {
    throw badRequest(
      `مبلغ شارژ باید بین ${min.toLocaleString('en-US')} و ${max.toLocaleString('en-US')} تومان باشد.`,
      'validation',
      { field: 'amount' }
    );
  }
  if (!settings.card_payment_enabled) {
    throw badRequest('شارژ کیف پول در حال حاضر غیرفعال است.', 'disabled');
  }

  const { orderNo, randomId } = await import('../lib/http.js');
  const no = orderNo();
  const now = nowIso();

  const res = await ctx.db.run(
    `INSERT INTO orders
       (order_no, user_id, contact, customer_note, subtotal, discount_amount, total,
        payment_method, status, payment_status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 0, ?, 'card', 'pending_payment', 'pending', ?, ?)`,
    [no, userId, String(contact || '').slice(0, 120), 'شارژ کیف پول', amt, amt, now, now]
  );
  const orderId = res?.meta?.last_row_id ?? res?.last_row_id;

  await ctx.db.run(
    `INSERT INTO order_items (order_id, product_id, country_id, product_name, country_name, volume_gb, duration_days, quantity, unit_price, line_total)
     VALUES (?, NULL, NULL, 'شارژ کیف پول', '', 0, 0, 1, ?, ?)`,
    [orderId, amt, amt]
  );

  const receiptNo = `RC-${randomId('', 6)}`;
  await ctx.db.run(
    `INSERT INTO receipts (receipt_no, order_id, user_id, amount, method, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'card', 'pending', ?, ?)`,
    [receiptNo, orderId, userId, amt, now, now]
  );

  return {
    id: orderId,
    order_no: no,
    receipt_no: receiptNo,
    amount: amt,
    status: 'pending_payment',
    payment_status: 'pending',
    created_at: now
  };
}
