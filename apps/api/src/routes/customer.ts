import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { presentPayment } from '@printy/domain';
import type { AppContext } from '../app.js';
import { clientIp } from '../app.js';
import { all, get, insert, run } from '../db/index.js';
import { AppError, conflict, notFound } from '../lib/errors.js';
import { newId, nextReferencePrefix } from '../lib/ids.js';
import { nowIso } from '../lib/time.js';
import { requireRole, requireVerifiedEmail, withIdempotency } from './helpers.js';
import { applyOrderAction, loadOrder, orderDetail } from '../services/orders.js';
import { acceptQuote, declineQuote, quoteView, requestQuoteChange } from '../services/quotes.js';
import { loadPaymentForOrder, startPayment } from '../payments/service.js';
import { listArtwork, listNotifications, uploadArtwork } from '../services/index.js';
import { markNotificationsRead } from '../services/events.js';
import { sealPublicToken } from '../services/public-tokens.js';

const specSchema = z.object({
  productCode: z.string().min(1),
  paperCode: z.string().min(1),
  gsm: z.coerce.number().int().min(60).max(600),
  sides: z.union([z.literal(1), z.literal(2)]),
  quantity: z.coerce.number().int().min(1).max(1_000_000),
  finishing: z.array(z.string()).max(10).default([]),
  speed: z.enum(['standard', 'faster', 'fastest']).default('standard'),
});

export async function registerCustomerRoutes(app: FastifyInstance, context: AppContext): Promise<void> {
  const { db, config, provider, limiter } = context;

  app.post('/api/customer/requests', async (request, reply) => {
    const user = requireRole(request, 'customer');
    requireVerifiedEmail(db, user);
    const body = z
      .object({
        spec: specSchema,
        deliveryLocation: z.string().trim().min(3, 'Tell us where to deliver').max(240),
        targetDate: z.string().datetime().optional(),
        notes: z.string().trim().max(2000).optional(),
        managerId: z.string().optional(),
        utm: z
          .object({ source: z.string().max(80).optional(), medium: z.string().max(80).optional(), campaign: z.string().max(80).optional() })
          .optional(),
        idempotencyKey: z.string().max(120).optional(),
      })
      .parse(request.body ?? {});

    let managerId = body.managerId ?? null;
    if (managerId) {
      const manager = get<{ verification_status: string }>(
        db,
        `SELECT verification_status FROM manager_profiles WHERE user_id = ?`,
        [managerId],
      );
      if (!manager || manager.verification_status !== 'verified') {
        throw new AppError(400, 'manager_unavailable', 'That manager is not accepting new work', {
          managerId: 'Choose another manager',
        });
      }
    } else {
      // Deterministic assignment: the verified manager with the fewest open requests.
      const candidate = get<{ user_id: string }>(
        db,
        `SELECT mp.user_id, COUNT(r.id) AS open_requests
           FROM manager_profiles mp
           JOIN users u ON u.id = mp.user_id AND u.status = 'active'
           LEFT JOIN requests r ON r.manager_id = mp.user_id AND r.status IN ('submitted','assigned','quoted')
          WHERE mp.verification_status = 'verified'
          GROUP BY mp.user_id
          ORDER BY open_requests ASC, mp.user_id ASC
          LIMIT 1`,
      );
      managerId = candidate?.user_id ?? null;
    }

    const result = withIdempotency(
      db,
      { key: body.idempotencyKey, userId: user.id, endpoint: 'POST /api/customer/requests', body },
      () => {
        const prefix = nextReferencePrefix('REQ');
        const count = get<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM requests WHERE reference LIKE ?', [`${prefix}-%`]);
        const reference = `${prefix}-${String((count?.n ?? 0) + 1).padStart(4, '0')}`;
        const id = newId('req');
        const timestamp = nowIso();
        insert(db, 'requests', {
          id,
          reference,
          customer_id: user.id,
          manager_id: managerId,
          created_by_user_id: user.id,
          status: managerId ? 'assigned' : 'submitted',
          product_code: body.spec.productCode,
          spec_json: JSON.stringify(body.spec),
          quantity: body.spec.quantity,
          target_date: body.targetDate ?? null,
          delivery_location: body.deliveryLocation,
          notes: body.notes ?? '',
          utm_source: body.utm?.source ?? null,
          utm_medium: body.utm?.medium ?? null,
          utm_campaign: body.utm?.campaign ?? null,
          created_at: timestamp,
          updated_at: timestamp,
        });
        return { statusCode: 201, payload: { id, reference, status: managerId ? 'assigned' : 'submitted', manager_id: managerId } };
      },
    );

    return reply.status(result.statusCode).send(result.payload);
  });

  app.get('/api/customer/requests', async (request) => {
    const user = requireRole(request, 'customer');
    const rows = all<Record<string, string | number>>(
      db,
      `SELECT r.id, r.reference, r.status, r.product_code, r.quantity, r.created_at, r.delivery_location,
              q.id AS quote_id, q.version AS quote_version, q.status AS quote_status,
              q.client_total_cents, q.expires_at,
              o.id AS order_id, o.reference AS order_reference, o.stage
         FROM requests r
         LEFT JOIN quotes q ON q.id = (SELECT id FROM quotes WHERE request_id = r.id ORDER BY version DESC LIMIT 1)
         LEFT JOIN orders o ON o.quote_id = q.id
        WHERE r.customer_id = ? ORDER BY r.created_at DESC LIMIT 50`,
      [user.id],
    );
    return rows.map((row) => ({
      id: row.id,
      reference: row.reference,
      status: row.status,
      product: row.product_code,
      quantity: row.quantity,
      created_at: row.created_at,
      delivery_location: row.delivery_location,
      quote: row.quote_id
        ? {
            id: row.quote_id,
            version: row.quote_version,
            status: row.order_id ? 'accepted' : row.quote_status,
            total_cents: row.client_total_cents,
            expires_at: row.expires_at,
          }
        : null,
      order: row.order_id ? { id: row.order_id, reference: row.order_reference, stage: row.stage } : null,
    }));
  });

  app.get('/api/customer/requests/:id', async (request) => {
    const user = requireRole(request, 'customer');
    const { id } = request.params as { id: string };
    const row = get<Record<string, string | number>>(db, 'SELECT * FROM requests WHERE id = ? AND customer_id = ?', [id, user.id]);
    if (!row) throw notFound('Request not found');
    const quotes = all<Record<string, string | number>>(db, 'SELECT id, version, status, client_total_cents, expires_at, created_at FROM quotes WHERE request_id = ? ORDER BY version DESC', [id]);
    const order = get<Record<string, string | number>>(db, 'SELECT id, reference, stage FROM orders WHERE request_id = ?', [id]);
    const messages = all<Record<string, string | number>>(db, 'SELECT id, author_role, body, created_at FROM messages WHERE request_id = ? ORDER BY created_at', [id]);
    return {
      id: row.id,
      reference: row.reference,
      status: row.status,
      product: row.product_code,
      spec: JSON.parse(String(row.spec_json)),
      quantity: row.quantity,
      delivery_location: row.delivery_location,
      notes: row.notes,
      target_date: row.target_date,
      created_at: row.created_at,
      quotes: quotes.map((quote) => ({
        ...quote,
        public_token: sealPublicToken(String(quote.id), config.callbackSecret),
      })),
      order: order ?? null,
      messages,
    };
  });

  app.get('/api/customer/quotes/:id', async (request) => {
    const user = requireRole(request, 'customer');
    const { id } = request.params as { id: string };
    const quote = get<{ request_id: string }>(db, 'SELECT request_id FROM quotes WHERE id = ?', [id]);
    if (!quote) throw notFound('Quote not found');
    const request_ = get<{ customer_id: string }>(db, 'SELECT customer_id FROM requests WHERE id = ?', [quote.request_id]);
    if (!request_ || request_.customer_id !== user.id) throw notFound('Quote not found');
    return quoteView(db, id, 'customer');
  });

  app.post('/api/customer/quotes/:id/accept', async (request, reply) => {
    const user = requireRole(request, 'customer');
    requireVerifiedEmail(db, user);
    limiter.hit(`accept:${user.id}`, 20, 60_000);
    const { id } = request.params as { id: string };
    const body = z
      .object({ expectedVersion: z.coerce.number().int().min(1), idempotencyKey: z.string().max(120).optional() })
      .parse(request.body ?? {});

    const result = withIdempotency(
      db,
      { key: body.idempotencyKey, userId: user.id, endpoint: `POST /api/customer/quotes/${id}/accept`, body },
      () => {
        const accepted = acceptQuote(db, {
          quoteId: id,
          customer: user,
          expectedVersion: body.expectedVersion,
          idempotencyKey: body.idempotencyKey,
        });
        return { statusCode: 200, payload: accepted };
      },
    );
    return reply.status(result.statusCode).send({ ...result.payload, replayed: result.replayed });
  });

  app.post('/api/customer/quotes/:id/decline', async (request) => {
    const user = requireRole(request, 'customer');
    const { id } = request.params as { id: string };
    const body = z.object({ reason: z.string().max(1000).optional() }).parse(request.body ?? {});
    declineQuote(db, { quoteId: id, customerId: user.id, reason: body.reason });
    return { declined: true };
  });

  app.post('/api/customer/quotes/:id/ask-change', async (request) => {
    const user = requireRole(request, 'customer');
    const { id } = request.params as { id: string };
    const body = z.object({ note: z.string().trim().min(3, 'Tell your manager what to change').max(2000) }).parse(request.body ?? {});
    requestQuoteChange(db, { quoteId: id, customerId: user.id, note: body.note });
    insert(db, 'messages', {
      id: newId('msg'),
      request_id: get<{ request_id: string }>(db, 'SELECT request_id FROM quotes WHERE id = ?', [id])?.request_id ?? null,
      author_id: user.id,
      author_role: 'customer',
      body: body.note,
      created_at: nowIso(),
    });
    return { requested: true };
  });

  app.get('/api/customer/orders', async (request) => {
    const user = requireRole(request, 'customer');
    const rows = all<{ id: string }>(db, 'SELECT id FROM orders WHERE customer_id = ? ORDER BY created_at DESC LIMIT 50', [user.id]);
    return rows
      .map((row) => loadOrder(db, row.id))
      .filter((row): row is NonNullable<typeof row> => Boolean(row))
      .map((row) => orderDetail(db, row, { user }));
  });

  app.get('/api/customer/orders/:id', async (request) => {
    const user = requireRole(request, 'customer');
    const { id } = request.params as { id: string };
    const order = loadOrder(db, id);
    if (!order || order.customer_id !== user.id) throw notFound('Order not found');
    return orderDetail(db, order, { user });
  });

  app.get('/api/customer/orders/:id/payment', async (request) => {
    const user = requireRole(request, 'customer');
    const { id } = request.params as { id: string };
    const order = loadOrder(db, id);
    if (!order || order.customer_id !== user.id) throw notFound('Order not found');
    const payment = loadPaymentForOrder(db, order.id);
    if (!payment) return { payment: null };
    return {
      payment: presentPayment(
        {
          id: payment.id,
          order_id: payment.order_id,
          quote_id: payment.quote_id,
          amount_cents: payment.amount_cents,
          currency: payment.currency,
          state: payment.state,
          provider: payment.provider,
          receipt: payment.receipt,
          provider_ref: null,
          created_at: payment.created_at,
          verified_at: payment.verified_at,
        },
        'customer',
      ),
    };
  });

  app.post('/api/customer/orders/:id/payment/start', async (request, reply) => {
    const user = requireRole(request, 'customer');
    limiter.hit(`stk:${user.id}`, 5, 60_000);
    const { id } = request.params as { id: string };
    const body = z.object({ phone: z.string().trim().min(9).max(20) }).parse(request.body ?? {});
    const order = loadOrder(db, id);
    if (!order || order.customer_id !== user.id) throw notFound('Order not found');
    const result = startPayment(db, provider, {
      orderId: order.id,
      customerId: user.id,
      phone: body.phone,
      paymentsEnabled: config.paymentsMode !== 'disabled',
    });
    return reply.status(201).send(result);
  });

  app.post('/api/customer/orders/:id/actions', async (request, reply) => {
    const user = requireRole(request, 'customer');
    const { id } = request.params as { id: string };
    const body = z
      .object({
        action: z.enum(['cancel', 'confirm_receipt', 'raise_dispute']),
        expectedRevision: z.coerce.number().int().min(0),
        handoverCode: z.string().max(20).optional(),
        reason: z.string().max(1000).optional(),
        idempotencyKey: z.string().max(120).optional(),
      })
      .parse(request.body ?? {});

    const order = loadOrder(db, id);
    if (!order || order.customer_id !== user.id) throw notFound('Order not found');

    const result = withIdempotency(
      db,
      { key: body.idempotencyKey, userId: user.id, endpoint: `POST /api/customer/orders/${id}/actions`, body },
      () => {
        const applied = applyOrderAction({
          db,
          order,
          user,
          action: body.action,
          expectedRevision: body.expectedRevision,
          handoverCode: body.handoverCode,
          reason: body.reason,
        });
        return {
          statusCode: 200,
          payload: {
            stage: applied.stage,
            revision: applied.revision,
            message: applied.message,
            order: orderDetail(db, applied.order, { user }),
          },
        };
      },
    );
    return reply.status(result.statusCode).send(result.payload);
  });

  app.post('/api/customer/orders/:id/reorder', async (request, reply) => {
    const user = requireRole(request, 'customer');
    const { id } = request.params as { id: string };
    const order = loadOrder(db, id);
    if (!order || order.customer_id !== user.id) throw notFound('Order not found');
    const requestRow = get<{ spec_json: string; delivery_location: string; product_code: string; quantity: number; notes: string }>(
      db,
      'SELECT spec_json, delivery_location, product_code, quantity, notes FROM requests WHERE id = ?',
      [order.request_id],
    );
    if (!requestRow) throw notFound('Request not found');
    const prefix = nextReferencePrefix('REQ');
    const count = get<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM requests WHERE reference LIKE ?', [`${prefix}-%`]);
    const newRequestId = newId('req');
    const timestamp = nowIso();
    const reference = `${prefix}-${String((count?.n ?? 0) + 1).padStart(4, '0')}`;
    insert(db, 'requests', {
      id: newRequestId,
      reference,
      customer_id: user.id,
      manager_id: order.manager_id,
      created_by_user_id: user.id,
      status: order.manager_id ? 'assigned' : 'submitted',
      product_code: requestRow.product_code,
      spec_json: requestRow.spec_json,
      quantity: requestRow.quantity,
      delivery_location: requestRow.delivery_location,
      notes: requestRow.notes,
      created_at: timestamp,
      updated_at: timestamp,
    });
    return reply.status(201).send({ id: newRequestId, reference });
  });

  app.post('/api/customer/artwork', async (request, reply) => {
    const user = requireRole(request, 'customer');
    const query = z.object({ orderId: z.string().min(3) }).parse(request.query ?? {});
    const file = await request.file();
    if (!file) throw new AppError(400, 'file_required', 'Choose a file to upload');
    const buffer = await file.toBuffer();
    const order = loadOrder(db, query.orderId);
    if (!order || order.customer_id !== user.id) throw notFound('Order not found');
    const result = uploadArtwork(db, config.mediaDir, {
      orderId: order.id,
      user,
      filename: file.filename,
      buffer,
    });
    return reply.status(201).send(result);
  });

  app.get('/api/customer/orders/:id/artwork', async (request) => {
    const user = requireRole(request, 'customer');
    const { id } = request.params as { id: string };
    const order = loadOrder(db, id);
    if (!order || order.customer_id !== user.id) throw notFound('Order not found');
    return listArtwork(db, order.id, user);
  });

  app.get('/api/customer/managers', async () => {
    const rows = all<Record<string, string | number>>(
      db,
      `SELECT u.id, u.full_name, mp.business_name, mp.verification_status
         FROM users u JOIN manager_profiles mp ON mp.user_id = u.id
        WHERE u.status = 'active' AND mp.verification_status = 'verified'
        ORDER BY u.full_name LIMIT 20`,
    );
    return rows.map((row) => ({
      id: row.id,
      name: row.full_name,
      business_name: row.business_name,
      verified: row.verification_status === 'verified',
    }));
  });

  app.get('/api/customer/notifications', async (request) => {
    const user = requireRole(request, 'customer', 'manager', 'printer', 'ops');
    return listNotifications(db, user.id);
  });

  app.post('/api/customer/notifications/read', async (request) => {
    const user = requireRole(request, 'customer', 'manager', 'printer', 'ops');
    markNotificationsRead(db, user.id);
    return { read: true };
  });

  app.post('/api/messages', async (request, reply) => {
    const user = requireRole(request, 'customer', 'manager');
    const body = z
      .object({ orderId: z.string().optional(), requestId: z.string().optional(), body: z.string().trim().min(1).max(4000) })
      .parse(request.body ?? {});
    if (!body.orderId && !body.requestId) throw new AppError(400, 'target_required', 'Choose the order or request to reply on');

    let requestId = body.requestId ?? null;
    if (body.orderId) {
      const order = loadOrder(db, body.orderId);
      if (!order) throw notFound('Order not found');
      const allowed = (user.role === 'customer' && order.customer_id === user.id) || (user.role === 'manager' && order.manager_id === user.id);
      if (!allowed) throw notFound('Order not found');
      requestId = order.request_id;
    } else if (body.requestId) {
      const row = get<{ customer_id: string; manager_id: string | null }>(db, 'SELECT customer_id, manager_id FROM requests WHERE id = ?', [body.requestId]);
      if (!row) throw notFound('Request not found');
      const allowed = (user.role === 'customer' && row.customer_id === user.id) || (user.role === 'manager' && row.manager_id === user.id);
      if (!allowed) throw notFound('Request not found');
    }

    insert(db, 'messages', {
      id: newId('msg'),
      request_id: requestId,
      order_id: body.orderId ?? null,
      author_id: user.id,
      author_role: user.role,
      body: body.body,
      created_at: nowIso(),
    });
    return reply.status(201).send({ sent: true });
  });

  app.get('/api/messages', async (request) => {
    const user = requireRole(request, 'customer', 'manager');
    const query = z.object({ orderId: z.string().optional(), requestId: z.string().optional() }).parse(request.query ?? {});
    if (query.orderId) {
      const order = loadOrder(db, query.orderId);
      if (!order) throw notFound('Order not found');
      const allowed = (user.role === 'customer' && order.customer_id === user.id) || (user.role === 'manager' && order.manager_id === user.id);
      if (!allowed) throw notFound('Order not found');
      return all(db, 'SELECT id, author_role, body, created_at FROM messages WHERE order_id = ? ORDER BY created_at', [query.orderId]);
    }
    if (query.requestId) {
      const row = get<{ customer_id: string; manager_id: string | null } & Record<string, unknown>>(db, 'SELECT customer_id, manager_id FROM requests WHERE id = ?', [query.requestId]);
      if (!row) throw notFound('Request not found');
      const allowed = (user.role === 'customer' && row.customer_id === user.id) || (user.role === 'manager' && row.manager_id === user.id);
      if (!allowed) throw notFound('Request not found');
      return all(db, 'SELECT id, author_role, body, created_at FROM messages WHERE request_id = ? ORDER BY created_at', [query.requestId]);
    }
    throw new AppError(400, 'target_required', 'Choose an order or request');
  });
}
