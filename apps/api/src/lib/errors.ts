/** One error shape for the whole API. No stack traces, no internals, no SQL. */
export class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly fields: Record<string, string>;

  constructor(statusCode: number, code: string, message: string, fields: Record<string, string> = {}) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.fields = fields;
  }
}

export const badRequest = (message: string, fields: Record<string, string> = {}) =>
  new AppError(400, 'bad_request', message, fields);
export const unauthorized = (message = 'Sign in to continue') => new AppError(401, 'unauthorized', message);
export const forbidden = (message = 'You do not have access to that') => new AppError(403, 'forbidden', message);
export const notFound = (message = 'Not found') => new AppError(404, 'not_found', message);
/** 409: the request was valid but the resource has moved on. First argument is the stable code. */
export const conflict = (code: string, message: string, fields: Record<string, string> = {}) =>
  new AppError(409, code, message, fields);
export const tooMany = (message = 'Too many attempts. Try again shortly.') =>
  new AppError(429, 'rate_limited', message);
export const unavailable = (message = 'This service is not available right now') =>
  new AppError(503, 'unavailable', message);
