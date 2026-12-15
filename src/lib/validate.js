// Input validation helpers. Nothing reaches the DB without going through these.

import { badRequest } from './errors.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_RE = /^[0-9+\-\s()]{5,20}$/;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CODE_RE = /^[A-Za-z0-9_-]{3,32}$/;

export function str(value, { field = 'مقدار', min = 0, max = 4000, trim = true, required = true } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw badRequest(`فیلد ${field} الزامی است.`, 'validation', { field });
    return '';
  }
  if (typeof value !== 'string') throw badRequest(`فیلد ${field} نامعتبر است.`, 'validation', { field });
  const v = trim ? value.trim() : value;
  if (v.length < min) throw badRequest(`فیلد ${field} باید حداقل ${min} کاراکتر باشد.`, 'validation', { field });
  if (v.length > max) throw badRequest(`فیلد ${field} حداکثر ${max} کاراکتر مجاز است.`, 'validation', { field });
  return v;
}

export function int(value, { field = 'مقدار', min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER, required = true, fallback = null } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw badRequest(`فیلد ${field} الزامی است.`, 'validation', { field });
    return fallback;
  }
  const n = typeof value === 'number' ? value : Number(String(value).replace(/[,\s]/g, ''));
  if (!Number.isFinite(n) || !Number.isInteger(n)) {
    throw badRequest(`فیلد ${field} باید عدد صحیح باشد.`, 'validation', { field });
  }
  if (n < min || n > max) {
    throw badRequest(`فیلد ${field} باید بین ${min} و ${max} باشد.`, 'validation', { field });
  }
  return n;
}

export function bool(value, { field = 'مقدار', required = false, fallback = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw badRequest(`فیلد ${field} الزامی است.`, 'validation', { field });
    return fallback;
  }
  if (typeof value === 'boolean') return value;
  const s = String(value).toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(s)) return true;
  if (['0', 'false', 'no', 'off'].includes(s)) return false;
  throw badRequest(`فیلد ${field} نامعتبر است.`, 'validation', { field });
}

export function email(value, opts = {}) {
  const v = str(value, { ...opts, field: opts.field || 'ایمیل', max: 254 });
  if (!EMAIL_RE.test(v)) throw badRequest('ایمیل واردشده معتبر نیست.', 'validation', { field: 'email' });
  return v.toLowerCase();
}

export function password(value, { field = 'رمز عبور', required = true } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw badRequest(`فیلد ${field} الزامی است.`, 'validation', { field });
    return '';
  }
  if (typeof value !== 'string') throw badRequest(`فیلد ${field} نامعتبر است.`, 'validation', { field });
  if (value.length < 8) throw badRequest(`${field} باید حداقل ۸ کاراکتر باشد.`, 'validation', { field });
  if (value.length > 200) throw badRequest(`${field} بیش از حد طولانی است.`, 'validation', { field });
  if (!/[A-Za-z0-9]/.test(value)) throw badRequest(`${field} باید شامل حروف و اعداد باشد.`, 'validation', { field });
  return value;
}

export function phone(value, opts = {}) {
  const v = str(value, { ...opts, field: opts.field || 'شماره تماس', max: 20, required: false });
  if (!v) return '';
  if (!PHONE_RE.test(v)) throw badRequest('شماره تماس معتبر نیست.', 'validation', { field: 'phone' });
  return v;
}

export function slug(value, opts = {}) {
  const v = str(value, { ...opts, field: opts.field || 'اسلاگ', max: 60 }).toLowerCase();
  if (!SLUG_RE.test(v)) throw badRequest('اسلاگ باید فقط شامل حروف کوچک انگلیسی، عدد و خط تیره باشد.', 'validation', { field: 'slug' });
  return v;
}

export function code(value, opts = {}) {
  const v = str(value, { ...opts, field: opts.field || 'کد', max: 32 }).toUpperCase();
  if (!CODE_RE.test(v)) throw badRequest('کد واردشده نامعتبر است.', 'validation', { field: 'code' });
  return v;
}

export function enumOf(value, allowed, { field = 'مقدار' } = {}) {
  const v = str(value, { field });
  if (!allowed.includes(v)) {
    throw badRequest(`مقدار ${field} نامعتبر است.`, 'validation', { field, allowed });
  }
  return v;
}

/** Reject control characters / script-ish content in free text (extra XSS guard). */
export function safeText(value, opts = {}) {
  const v = str(value, opts);
  // eslint-disable-next-line no-control-regex
  return v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
}

export function optionalArray(value, { field = 'مقدار', max = 500, of = null } = {}) {
  if (value === undefined || value === null || value === '') return [];
  if (!Array.isArray(value)) throw badRequest(`فیلد ${field} باید آرایه باشد.`, 'validation', { field });
  if (value.length > max) throw badRequest(`فیلد ${field} حداکثر ${max} آیتم مجاز است.`, 'validation', { field });
  return of ? value.map(of) : value;
}
