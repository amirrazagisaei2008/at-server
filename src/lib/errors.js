// Typed API errors — every route throws these; index.js renders them as JSON.

export class ApiError extends Error {
  constructor(status, message, code = 'error', extra = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export const badRequest = (msg, code = 'bad_request', extra = null) =>
  new ApiError(400, msg, code, extra);
export const unauthorized = (msg = 'ابتدا وارد حساب خود شوید.', code = 'unauthorized') =>
  new ApiError(401, msg, code);
export const forbidden = (msg = 'دسترسی مجاز نیست.', code = 'forbidden') =>
  new ApiError(403, msg, code);
export const notFound = (msg = 'موردی یافت نشد.', code = 'not_found') =>
  new ApiError(404, msg, code);
export const conflict = (msg, code = 'conflict') => new ApiError(409, msg, code);
export const tooMany = (msg = 'تعداد درخواست‌ها بیش از حد مجاز است. کمی بعد دوباره تلاش کنید.') =>
  new ApiError(429, msg, 'rate_limited');
export const serverError = (msg = 'خطای داخلی سرور.', code = 'server_error') =>
  new ApiError(500, msg, code);
