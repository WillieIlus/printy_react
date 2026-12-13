import type { FastifyRequest } from 'fastify';
import type { Db } from '../db/index.js';
import { get, insert } from '../db/index.js';
import { AppError, forbidden, unauthorized } from '../lib/errors.js';
import { nowIso } from '../lib/time.js';
import type { AuthUser } from '../services/orders.js';

export function requireUser(request: FastifyRequest): AuthUser {
  if (!request.auth) throw unauthorized();
  return request.auth.user;
}

export function requireRole(request: FastifyRequest, ...roles: AuthUser['role'][]): AuthUser {
  const user = requireUser(request);
  if (!roles.includes(user.role)) {
    throw forbidden('That area is not available to your account type');
  }
  return user;
}

export function requireVerifiedEmail(db: Db, user: AuthUser): void {
  const row = get<{ email_verified_at: string | null }>(db, 'SELECT email_verified_at FROM users WHERE id = ?', [user.id]);
  if (!row?.email_verified_at) {
    throw new AppError(403, 'email_unverified', 'Confirm your email address before continuing');
  }
}

export function pagination(request: FastifyRequest): { limit: number; offset: number } {
  const query = request.query as Record<string, string | undefined>;
  const limit = Math.min(100, Math.max(1, Number(query.limit ?? 25) || 25));
  const offset = Math.max(0, Number(query.offset ?? 0) || 0);
  return { limit, offset };
}

/**
 * Idempotency for money-adjacent commands: replaying the same key returns the stored
 * response instead of creating a second order or payment.
 */
export function withIdempotency<T>(
  db: Db,
  input: { key: string | undefined; userId: string; endpoint: string; body: unknown },
  run: () => { statusCode: number; payload: T },
): { statusCode: number; payload: T; replayed: boolean } {
  if (!input.key) {
    const result = run();
    return { ...result, replayed: false };
  }
  const stored = get<{ response_json: string; status_code: number }>(
    db,
    'SELECT response_json, status_code FROM idempotency_keys WHERE key = ? AND user_id = ?',
    [input.key, input.userId],
  );
  if (stored) {
    return { statusCode: stored.status_code, payload: JSON.parse(stored.response_json) as T, replayed: true };
  }
  const result = run();
  insert(db, 'idempotency_keys', {
    key: input.key,
    user_id: input.userId,
    endpoint: input.endpoint,
    request_hash: JSON.stringify(input.body ?? {}).slice(0, 500),
    response_json: JSON.stringify(result.payload),
    status_code: result.statusCode,
    created_at: nowIso(),
  });
  return { ...result, replayed: false };
}
