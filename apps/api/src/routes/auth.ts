import type { FastifyInstance } from 'fastify';
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { AppContext } from '../app.js';
import { clientIp } from '../app.js';
import { get, insert, run } from '../db/index.js';
import { AppError, forbidden, unauthorized } from '../lib/errors.js';
import { newId } from '../lib/ids.js';
import { addHours, nowIso } from '../lib/time.js';
import { hashPassword, verifyPassword } from '../auth/password.js';
import { createSession, revokeAllSessions, revokeSession, sessionCookie } from '../auth/sessions.js';
import { requireUser } from './helpers.js';
import { recordEvent } from '../services/events.js';

const emailSchema = z.string().trim().min(3).max(254).email('Enter a valid email address');
const passwordSchema = z.string().min(10, 'Use at least 10 characters').max(200);
const registerSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
  fullName: z.string().trim().min(2, 'Enter your name').max(120),
  phone: z.string().trim().max(30).optional(),
  role: z.enum(['customer', 'manager', 'printer']).default('customer'),
  businessName: z.string().trim().max(160).optional(),
});
const signInSchema = z.object({ email: emailSchema, password: z.string().min(1, 'Enter your password') });

export const normaliseEmail = (email: string): string => email.trim().toLowerCase();

const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');

export async function registerAuthRoutes(app: FastifyInstance, context: AppContext): Promise<void> {
  const { db, config, limiter } = context;

  app.post('/api/auth/register', async (request, reply) => {
    const ip = clientIp(request, config.trustedProxies);
    limiter.hit(`register:${ip}`, 5, 3600_000);
    const body = registerSchema.parse(request.body ?? {});
    const emailNormalized = normaliseEmail(body.email);
    const existing = get<{ id: string }>(db, 'SELECT id FROM users WHERE email_normalized = ?', [emailNormalized]);
    if (existing) {
      throw new AppError(409, 'email_taken', 'An account with that email already exists', {
        email: 'This email is already registered. Sign in instead.',
      });
    }
    if (body.role !== 'customer' && !body.businessName) {
      throw new AppError(400, 'business_name_required', 'Tell us your business or shop name', {
        businessName: 'Business name is required for managers and printers',
      });
    }

    const userId = newId('usr');
    const timestamp = nowIso();
    insert(db, 'users', {
      id: userId,
      email: body.email,
      email_normalized: emailNormalized,
      password_hash: hashPassword(body.password),
      full_name: body.fullName,
      phone: body.phone ?? null,
      role: body.role,
      status: 'active',
      created_at: timestamp,
      updated_at: timestamp,
    });

    if (body.role === 'manager') {
      insert(db, 'manager_profiles', {
        user_id: userId,
        business_name: body.businessName ?? body.fullName,
        verification_status: 'pending',
        created_at: timestamp,
        updated_at: timestamp,
      });
    }
    if (body.role === 'printer') {
      insert(db, 'printer_profiles', {
        user_id: userId,
        shop_name: body.businessName ?? body.fullName,
        live_status: 'draft',
        verification_status: 'pending',
        created_at: timestamp,
        updated_at: timestamp,
      });
    }

    const token = randomBytes(32).toString('base64url');
    insert(db, 'email_tokens', {
      id: newId('tok'),
      user_id: userId,
      purpose: 'verify_email',
      token_hash: hashToken(token),
      expires_at: addHours(new Date(), 24).toISOString(),
      created_at: timestamp,
    });
    // The verification link itself is an email payload, not a notification template.
    const verifyUrl = `${config.appUrl}/verify-email?token=${token}`;
    insert(db, 'outbox', {
      id: newId('obx'),
      kind: 'email',
      payload_json: JSON.stringify({
        to: body.email,
        name: body.fullName,
        subject: 'Confirm your Printy email',
        body: `Welcome to Printy. Confirm your email to start using your account:\n\n${verifyUrl}\n\nThis link expires in 24 hours.`,
      }),
      attempts: 0,
      next_attempt_at: nowIso(),
      created_at: nowIso(),
    });

    recordEvent(db, {
      entityType: 'user',
      entityId: userId,
      type: 'registered',
      actorId: userId,
      actorRole: body.role,
      toState: 'pending_verification',
      metadata: { role: body.role },
    });

    return reply.status(201).send({
      id: userId,
      email: body.email,
      role: body.role,
      email_verified: false,
      // The token is returned only in non-production so the demo can verify without email.
      ...(config.isProduction ? {} : { dev_verification_token: token }),
    });
  });

  app.post('/api/auth/verify-email', async (request, reply) => {
    const body = z.object({ token: z.string().min(10) }).parse(request.body ?? {});
    const row = get<{ id: string; user_id: string; used_at: string | null; expires_at: string }>(
      db,
      "SELECT id, user_id, used_at, expires_at FROM email_tokens WHERE token_hash = ? AND purpose = 'verify_email'",
      [hashToken(body.token)],
    );
    if (!row || row.used_at) throw new AppError(400, 'invalid_token', 'That link is not valid any more');
    if (new Date(row.expires_at).getTime() <= Date.now()) {
      throw new AppError(400, 'expired_token', 'That link has expired. Sign in to request a new one.');
    }
    run(db, 'UPDATE email_tokens SET used_at = ? WHERE id = ?', [nowIso(), row.id]);
    run(db, 'UPDATE users SET email_verified_at = ?, updated_at = ? WHERE id = ?', [nowIso(), nowIso(), row.user_id]);
    recordEvent(db, {
      entityType: 'user',
      entityId: row.user_id,
      type: 'email_verified',
      actorId: row.user_id,
      actorRole: 'system',
      toState: 'active',
    });
    return reply.send({ verified: true });
  });

  app.post('/api/auth/resend-verification', async (request, reply) => {
    const user = requireUser(request);
    const row = get<{ email_verified_at: string | null; email: string; full_name: string }>(
      db,
      'SELECT email_verified_at, email, full_name FROM users WHERE id = ?',
      [user.id],
    );
    if (!row) throw unauthorized();
    if (row.email_verified_at) return reply.send({ already_verified: true });
    const token = randomBytes(32).toString('base64url');
    insert(db, 'email_tokens', {
      id: newId('tok'),
      user_id: user.id,
      purpose: 'verify_email',
      token_hash: hashToken(token),
      expires_at: addHours(new Date(), 24).toISOString(),
      created_at: nowIso(),
    });
    insert(db, 'outbox', {
      id: newId('obx'),
      kind: 'email',
      payload_json: JSON.stringify({
        to: row.email,
        name: row.full_name,
        subject: 'Confirm your Printy email',
        body: `Confirm your email: ${config.appUrl}/verify-email?token=${token}`,
      }),
      attempts: 0,
      next_attempt_at: nowIso(),
      created_at: nowIso(),
    });
    return reply.send({ sent: true, ...(config.isProduction ? {} : { dev_verification_token: token }) });
  });

  app.post('/api/auth/sign-in', async (request, reply) => {
    const ip = clientIp(request, config.trustedProxies);
    const body = signInSchema.parse(request.body ?? {});
    const emailNormalized = normaliseEmail(body.email);
    limiter.hit(`signin:ip:${ip}`, 30, 900_000);
    limiter.hit(`signin:acct:${emailNormalized}`, 10, 900_000);

    const user = get<{ id: string; password_hash: string; role: 'customer' | 'manager' | 'printer' | 'ops'; full_name: string; email: string; status: string; email_verified_at: string | null }>(
      db,
      'SELECT id, password_hash, role, full_name, email, status, email_verified_at FROM users WHERE email_normalized = ?',
      [emailNormalized],
    );
    // Uniform failure: never reveal whether the account exists.
    if (!user || !verifyPassword(body.password, user.password_hash)) {
      throw new AppError(401, 'invalid_credentials', 'That email or password is not correct');
    }
    if (user.status !== 'active') throw forbidden('This account is suspended. Contact Printy support.');

    const session = createSession(db, user.id, {
      ttlHours: config.sessionTtlHours,
      ip,
      userAgent: String(request.headers['user-agent'] ?? ''),
    });
    reply.header(
      'set-cookie',
      sessionCookie(session.token, {
        maxAgeSeconds: config.sessionTtlHours * 3600,
        sameSite: config.cookieSameSite,
        secure: config.cookieSecure,
      }),
    );
    return reply.send({
      user: { id: user.id, role: user.role, full_name: user.full_name, email: user.email },
      email_verified: Boolean(user.email_verified_at),
      csrf_token: session.csrfToken,
    });
  });

  app.post('/api/auth/sign-out', async (request, reply) => {
    if (request.auth) revokeSession(db, request.auth.sessionId);
    reply.header(
      'set-cookie',
      sessionCookie('', { maxAgeSeconds: 0, sameSite: config.cookieSameSite, secure: config.cookieSecure }),
    );
    return reply.send({ signed_out: true });
  });

  app.get('/api/auth/me', async (request, reply) => {
    if (!request.auth) return reply.send({ user: null });
    const profile = get<{ email_verified_at: string | null; phone: string | null; origin_manager_id: string | null }>(
      db,
      'SELECT email_verified_at, phone, origin_manager_id FROM users WHERE id = ?',
      [request.auth.user.id],
    );
    const verification =
      request.auth.user.role === 'manager'
        ? get<{ verification_status: string; business_name: string }>(
            db,
            'SELECT verification_status, business_name FROM manager_profiles WHERE user_id = ?',
            [request.auth.user.id],
          )
        : request.auth.user.role === 'printer'
          ? get<{ verification_status: string; live_status: string; shop_name: string }>(
              db,
              'SELECT verification_status, live_status, shop_name FROM printer_profiles WHERE user_id = ?',
              [request.auth.user.id],
            )
          : undefined;

    return reply.send({
      user: {
        id: request.auth.user.id,
        role: request.auth.user.role,
        full_name: request.auth.user.fullName,
        email: request.auth.user.email,
        phone: profile?.phone ?? null,
        email_verified: Boolean(profile?.email_verified_at),
        origin_manager_id: profile?.origin_manager_id ?? null,
      },
      profile: verification ?? null,
      csrf_token: request.auth.csrfToken,
      payments_mode: config.paymentsMode,
    });
  });

  app.post('/api/auth/change-password', async (request, reply) => {
    const user = requireUser(request);
    const body = z
      .object({ current_password: z.string().min(1), new_password: passwordSchema })
      .parse(request.body ?? {});
    const row = get<{ password_hash: string }>(db, 'SELECT password_hash FROM users WHERE id = ?', [user.id]);
    if (!row || !verifyPassword(body.current_password, row.password_hash)) {
      throw new AppError(400, 'invalid_password', 'Your current password is not correct', {
        current_password: 'That is not your current password',
      });
    }
    run(db, 'UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', [
      hashPassword(body.new_password),
      nowIso(),
      user.id,
    ]);
    revokeAllSessions(db, user.id, request.auth?.sessionId);
    recordEvent(db, {
      entityType: 'user',
      entityId: user.id,
      type: 'password_changed',
      actorId: user.id,
      actorRole: user.role,
    });
    return reply.send({ changed: true });
  });

  app.post('/api/auth/forgot-password', async (request, reply) => {
    const ip = clientIp(request, config.trustedProxies);
    limiter.hit(`forgot:${ip}`, 5, 3600_000);
    const body = z.object({ email: emailSchema }).parse(request.body ?? {});
    const user = get<{ id: string; email: string; full_name: string }>(
      db,
      'SELECT id, email, full_name FROM users WHERE email_normalized = ?',
      [normaliseEmail(body.email)],
    );
    let devToken: string | undefined;
    if (user) {
      const token = randomBytes(32).toString('base64url');
      devToken = config.isProduction ? undefined : token;
      insert(db, 'email_tokens', {
        id: newId('tok'),
        user_id: user.id,
        purpose: 'reset_password',
        token_hash: hashToken(token),
        expires_at: addHours(new Date(), 2).toISOString(),
        created_at: nowIso(),
      });
      insert(db, 'outbox', {
        id: newId('obx'),
        kind: 'email',
        payload_json: JSON.stringify({
          to: user.email,
          name: user.full_name,
          subject: 'Reset your Printy password',
          body: `Reset your password within 2 hours: ${config.appUrl}/reset-password?token=${token}`,
        }),
        attempts: 0,
        next_attempt_at: nowIso(),
        created_at: nowIso(),
      });
    }
    // Same answer whether or not the account exists.
    return reply.send({ sent: true, ...(devToken ? { dev_reset_token: devToken } : {}) });
  });

  app.post('/api/auth/reset-password', async (request, reply) => {
    const body = z.object({ token: z.string().min(10), password: passwordSchema }).parse(request.body ?? {});
    const row = get<{ id: string; user_id: string; used_at: string | null; expires_at: string }>(
      db,
      "SELECT id, user_id, used_at, expires_at FROM email_tokens WHERE token_hash = ? AND purpose = 'reset_password'",
      [hashToken(body.token)],
    );
    if (!row || row.used_at) throw new AppError(400, 'invalid_token', 'That reset link is not valid any more');
    if (new Date(row.expires_at).getTime() <= Date.now()) throw new AppError(400, 'expired_token', 'That reset link has expired');
    run(db, 'UPDATE email_tokens SET used_at = ? WHERE id = ?', [nowIso(), row.id]);
    run(db, 'UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', [
      hashPassword(body.password),
      nowIso(),
      row.user_id,
    ]);
    revokeAllSessions(db, row.user_id);
    recordEvent(db, {
      entityType: 'user',
      entityId: row.user_id,
      type: 'password_reset',
      actorId: row.user_id,
      actorRole: 'system',
    });
    return reply.send({ reset: true });
  });
}
