import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { ZodError } from 'zod';
import { DomainError } from '@printy/domain';
import type { Config } from './env.js';
import type { Db } from './db/index.js';
import { AppError } from './lib/errors.js';
import { RateLimiter } from './auth/rate-limit.js';
import { CSRF_HEADER, SESSION_COOKIE, findSession, isSessionLive } from './auth/sessions.js';
import { get } from './db/index.js';
import { SimulatorProvider, type PaymentProvider } from './payments/provider.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerPublicRoutes } from './routes/public.js';
import { registerCustomerRoutes } from './routes/customer.js';
import { registerManagerRoutes } from './routes/manager.js';
import { registerPrinterRoutes } from './routes/printer.js';
import { registerOpsRoutes } from './routes/ops.js';
import { registerPaymentRoutes } from './routes/payments.js';
import { registerFileRoutes } from './routes/files.js';
import type { AuthUser } from './services/orders.js';
import { runSweeps } from './workers/sweeps.js';

export interface AuthContext {
  user: AuthUser;
  sessionId: string;
  csrfToken: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth?: AuthContext;
  }
}

export interface AppContext {
  db: Db;
  config: Config;
  provider: PaymentProvider;
  limiter: RateLimiter;
  /** Called by the in-process worker; disabled in tests. */
  sweeps?: () => void;
}

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const CSRF_EXEMPT = [/^\/api\/auth\/(sign-in|register|forgot-password|reset-password)/, /^\/api\/payments\/callback/];

export function clientIp(request: FastifyRequest, trustedProxies: readonly string[]): string {
  const socketIp = request.socket.remoteAddress ?? '0.0.0.0';
  if (trustedProxies.length === 0) return socketIp;
  if (!trustedProxies.includes(socketIp)) return socketIp;
  const header = request.headers['x-forwarded-for'];
  const chain = (Array.isArray(header) ? header.join(',') : header ?? '').split(',').map((v) => v.trim()).filter(Boolean);
  return chain[chain.length - 1] ?? socketIp;
}

export async function buildApp(context: AppContext): Promise<FastifyInstance> {
  const app = Fastify({
    logger: context.config.env === 'test' ? false : { level: process.env.LOG_LEVEL ?? 'info' },
    bodyLimit: 1024 * 1024,
    trustProxy: false,
  });

  await app.register(cookie);
  await app.register(multipart, {
    limits: { fileSize: 25 * 1024 * 1024, files: 1, fields: 10 },
  });

  app.addHook('onRequest', async (request) => {
    const cookieToken = request.cookies[SESSION_COOKIE];
    if (!cookieToken) return;
    const session = findSession(context.db, cookieToken);
    if (!isSessionLive(session)) return;
    const user = get<{ id: string; role: AuthUser['role']; full_name: string; email: string; status: string }>(
      context.db,
      'SELECT id, role, full_name, email, status FROM users WHERE id = ?',
      [session.user_id],
    );
    if (!user || user.status !== 'active') return;
    request.auth = {
      user: { id: user.id, role: user.role, fullName: user.full_name, email: user.email },
      sessionId: session.id,
      csrfToken: session.csrf_token,
    };
  });

  // CSRF: double-submit token bound to the session, required on every unsafe request
  // except the auth entry points and provider callbacks (which authenticate differently).
  app.addHook('preHandler', async (request) => {
    if (!UNSAFE.has(request.method)) return;
    if (!request.auth) return;
    const path = request.url.split('?')[0] ?? '';
    if (CSRF_EXEMPT.some((pattern) => pattern.test(path))) return;
    const presented = String(request.headers[CSRF_HEADER] ?? '');
    const expected = request.auth.csrfToken;
    if (!presented || presented.length !== expected.length) {
      throw new AppError(403, 'csrf_failed', 'Your session needs refreshing. Reload the page and try again.');
    }
    let mismatch = 0;
    for (let i = 0; i < expected.length; i += 1) mismatch |= expected.charCodeAt(i) ^ presented.charCodeAt(i);
    if (mismatch !== 0) {
      throw new AppError(403, 'csrf_failed', 'Your session needs refreshing. Reload the page and try again.');
    }
  });

  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'same-origin');
    // The HTML document may need to be framed (a hosted preview, an embedded checkout-style
    // flow); JSON, assets and downloads may not. Frames are refused unless the deployment
    // lists its ancestors explicitly, so the default is still DENY.
    const isDocument = reply.getHeader('content-type')?.toString().startsWith('text/html') ?? false;
    if (isDocument) {
      reply.header('content-security-policy', `frame-ancestors ${context.config.frameAncestors.join(' ') || "'none'"}`);
    } else {
      reply.header('x-frame-options', 'DENY');
    }
    return payload;
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AppError) {
      reply.status(error.statusCode).send({ error: { code: error.code, message: error.message, fields: error.fields } });
      return;
    }
    if (error instanceof ZodError) {
      const fields: Record<string, string> = {};
      for (const issue of error.issues) {
        const key = issue.path.join('.') || 'body';
        if (!fields[key]) fields[key] = issue.message;
      }
      reply.status(400).send({ error: { code: 'validation_failed', message: 'Check the highlighted fields', fields } });
      return;
    }
    if (error instanceof DomainError) {
      reply.status(400).send({ error: { code: error.code, message: error.message, fields: error.fields } });
      return;
    }
    const statusCode = (error as { statusCode?: number }).statusCode;
    if (statusCode === 413) {
      reply.status(413).send({ error: { code: 'payload_too_large', message: 'That request is too large' } });
      return;
    }
    if (typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500) {
      // Fastify's own rejections (unsupported content type, malformed JSON, oversized body)
      // are client errors: surface them as such instead of dressing them up as a server fault.
      reply.status(statusCode).send({
        error: {
          code: 'request_rejected',
          message:
            statusCode === 415
              ? 'That content type is not accepted here'
              : statusCode === 400
                ? 'That request could not be read'
                : 'That request was rejected',
        },
      });
      return;
    }
    request.log.error({ err: error }, 'unhandled_error');
    reply.status(500).send({ error: { code: 'internal_error', message: 'Something went wrong on our side' } });
  });

  // Single-origin mode: serve the built client from this process so one host holds both the
  // app and the API (`SERVE_WEB=1`). The client already calls `/api` relatively, so cookies and
  // CSRF work without any CORS exemption. Without a build, fall back to the descriptor below.
  const indexFile = path.join(context.config.webDist, 'index.html');
  const servingWeb = context.config.serveWeb && existsSync(indexFile);

  app.setNotFoundHandler((request, reply) => {
    const { pathname } = new URL(request.url, 'http://placeholder');
    // Client-side routes (`/app/manager`, `/q/<token>`, …) must return the shell, not JSON.
    if (servingWeb && !pathname.startsWith('/api') && (request.method === 'GET' || request.method === 'HEAD')) {
      return reply.sendFile('index.html');
    }
    reply.status(404).send({ error: { code: 'not_found', message: `No route for ${request.method} ${pathname}` } });
  });

  const health = () => {
    const row = context.db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get() as { n: number };
    return { status: 'ok', migrations: row.n, payments: context.config.paymentsMode };
  };
  if (servingWeb) {
    await app.register(fastifyStatic, {
      root: context.config.webDist,
      // `/*` serves the hashed assets; anything missing falls through to the SPA shell below.
      wildcard: true,
      index: false,
    });
    app.get('/', async (_request, reply) => reply.sendFile('index.html'));
    app.get('/api', async () => ({
      service: 'printy-api',
      status: 'ok',
      payments: context.config.paymentsMode,
      health: '/api/health',
      ready: '/api/ready',
    }));
  }

  // The API's own port is previewed as often as the web client's, so answer the root with a
  // small service descriptor instead of a bare 404.
  if (!servingWeb) {
    app.get('/', async () => ({
      service: 'printy-api',
      status: 'ok',
      payments: context.config.paymentsMode,
      web: context.config.webOrigin,
      health: '/api/health',
      ready: '/api/ready',
    }));
  }

  app.get('/api/health', async () => health());
  app.get('/api/ready', async (_request, reply) => {
    try {
      const result = health();
      return reply.send(result);
    } catch {
      return reply.status(503).send({ status: 'not_ready' });
    }
  });

  await registerAuthRoutes(app, context);
  await registerPublicRoutes(app, context);
  await registerCustomerRoutes(app, context);
  await registerManagerRoutes(app, context);
  await registerPrinterRoutes(app, context);
  await registerOpsRoutes(app, context);
  await registerPaymentRoutes(app, context);
  await registerFileRoutes(app, context);

  if (context.config.workerMode === 'inline') {
    const timer = setInterval(() => {
      try {
        runSweeps(context.db);
      } catch (error) {
        app.log.error({ err: error }, 'sweep_failed');
      }
    }, 60_000);
    timer.unref();
    app.addHook('onClose', async () => clearInterval(timer));
  }

  return app;
}

export function simulatorProvider(config: Config): PaymentProvider {
  return new SimulatorProvider(config.simulatorSecret);
}
