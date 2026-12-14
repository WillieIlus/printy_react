import { createHash, randomBytes } from 'node:crypto';
import type { Db } from '../db/index.js';
import { get, insert, run } from '../db/index.js';
import { newId } from '../lib/ids.js';
import { addHours, nowIso } from '../lib/time.js';

/**
 * The session cookie is `HttpOnly` and host-only. `SameSite` defaults to `Lax`, which is right
 * for a normal top-level app; a deployment that embeds the client in someone else's frame needs
 * `SameSite=None; Secure`, because a `Lax` cookie is not sent inside a cross-site frame.
 */
export function sessionCookie(
  token: string,
  options: { maxAgeSeconds: number; sameSite: 'lax' | 'strict' | 'none'; secure: boolean },
): string {
  const sameSite = options.sameSite.charAt(0).toUpperCase() + options.sameSite.slice(1);
  const parts = [
    `${SESSION_COOKIE}=${token}`,
    'HttpOnly',
    'Path=/',
    `SameSite=${sameSite}`,
    `Max-Age=${options.maxAgeSeconds}`,
  ];
  // A `None` cookie without `Secure` is rejected outright by browsers.
  if (options.secure || options.sameSite === 'none') parts.push('Secure');
  return parts.join('; ');
}

export const SESSION_COOKIE = 'printy_sid';
export const CSRF_HEADER = 'x-csrf-token';

export interface SessionRecord {
  id: string;
  user_id: string;
  csrf_token: string;
  expires_at: string;
  revoked_at: string | null;
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

export function createSession(
  db: Db,
  userId: string,
  options: { ttlHours: number; ip?: string | null; userAgent?: string | null },
): { token: string; csrfToken: string; expiresAt: string } {
  const token = randomBytes(32).toString('base64url');
  const csrfToken = randomBytes(24).toString('base64url');
  const expiresAt = addHours(new Date(), options.ttlHours).toISOString();
  insert(db, 'sessions', {
    id: newId('sess'),
    user_id: userId,
    token_hash: sha256(token),
    csrf_token: csrfToken,
    created_at: nowIso(),
    expires_at: expiresAt,
    ip: options.ip ?? null,
    user_agent: options.userAgent ?? null,
  });
  return { token, csrfToken, expiresAt };
}

export function findSession(db: Db, token: string): SessionRecord | undefined {
  if (!token) return undefined;
  return get<SessionRecord>(
    db,
    `SELECT id, user_id, csrf_token, expires_at, revoked_at
       FROM sessions WHERE token_hash = ?`,
    [sha256(token)],
  );
}

export function isSessionLive(session: SessionRecord | undefined, now = new Date()): session is SessionRecord {
  if (!session) return false;
  if (session.revoked_at) return false;
  return new Date(session.expires_at).getTime() > now.getTime();
}

export function revokeSession(db: Db, sessionId: string): void {
  run(db, 'UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', [nowIso(), sessionId]);
}

export function revokeAllSessions(db: Db, userId: string, exceptId?: string): void {
  run(db, 'UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL AND id <> ?', [
    nowIso(),
    userId,
    exceptId ?? '',
  ]);
}
