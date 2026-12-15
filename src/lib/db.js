// Thin, parameterised wrapper over Cloudflare D1.
// Named bindings ({:name}) + positional arrays are both supported.
// All SQL goes through here so nothing can concatenate user input.

import { serverError } from './errors.js';

function bindArgs(params) {
  if (!params) return [];
  if (Array.isArray(params)) return params;
  if (typeof params === 'object') return params;
  return [params];
}

/** Replace {:name} placeholders with ? and return positional args in order. */
function compile(sql, params) {
  if (!params || Array.isArray(params) || typeof params !== 'object') {
    return { sql, args: bindArgs(params) };
  }
  const args = [];
  const out = sql.replace(/\{:\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}/g, (_m, name) => {
    if (!(name in params)) throw serverError(`پارامتر ${name} ارسال نشده است.`, 'missing_param');
    args.push(params[name]);
    return '?';
  });
  return { sql: out, args };
}

export function createDb(d1) {
  async function run(sql, params) {
    try {
      const c = compile(sql, params);
      return await d1.prepare(c.sql).bind(...c.args).run();
    } catch (e) {
      throw wrap(e, sql);
    }
  }

  async function get(sql, params) {
    try {
      const c = compile(sql, params);
      return await d1.prepare(c.sql).bind(...c.args).first();
    } catch (e) {
      throw wrap(e, sql);
    }
  }

  async function all(sql, params) {
    try {
      const c = compile(sql, params);
      const res = await d1.prepare(c.sql).bind(...c.args).all();
      return res.results || [];
    } catch (e) {
      throw wrap(e, sql);
    }
  }

  /** Execute several statements as one logical unit (D1 has no BEGIN in HTTP API,
   *  so we rely on single-statement atomicity + application-level guards; see services/wallet.js). */
  async function batch(statements) {
    try {
      const prepared = statements.map(({ sql, params }) => {
        const c = compile(sql, params);
        return d1.prepare(c.sql).bind(...c.args);
      });
      const res = await d1.batch(prepared);
      return res;
    } catch (e) {
      throw wrap(e, 'batch');
    }
  }

  async function exec(sql) {
    try {
      return await d1.prepare(sql).run();
    } catch (e) {
      throw wrap(e, sql);
    }
  }

  return { raw: d1, run, get, all, batch, exec };
}

function wrap(e, sql) {
  if (!e) return serverError();
  const msg = String(e.message || e);
  if (/UNIQUE constraint failed/i.test(msg)) {
    const err = serverError('این رکورد تکراری است.', 'unique_violation');
    err.status = 409;
    err.code = 'unique_violation';
    err.extra = { detail: msg };
    return err;
  }
  if (/FOREIGN KEY constraint failed/i.test(msg)) {
    const err = serverError('رکورد وابسته یافت نشد.', 'foreign_key_violation');
    err.status = 409;
    return err;
  }
  const err = serverError('خطای پایگاه داده.', 'db_error');
  err.extra = { detail: msg.slice(0, 300), sql: String(sql).slice(0, 200) };
  return err;
}
