import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../app.js';
import { all, get, insert, update } from '../db/index.js';
import { AppError, notFound } from '../lib/errors.js';
import { nowIso } from '../lib/time.js';
import { requireRole } from './helpers.js';
import { applyOrderAction, loadOrder, orderDetail } from '../services/orders.js';
import {
  eligiblePrinters,
  loadRequest,
  parseSpec,
  previewQuote,
  quoteView,
  sendQuote,
} from '../services/quotes.js';
import { offerAssignment } from '../services/assignments.js';
import { listArtwork, reviewArtwork } from '../services/artwork.js';
import { sealPublicToken } from '../services/public-tokens.js';

export async function registerManagerRoutes(app: FastifyInstance, context: AppContext): Promise<void> {
  const { db, config } = context;

  app.get('/api/manager/profile', async (request) => {
    const user = requireRole(request, 'manager');
    const profile = get<Record<string, string | number>>(db, 'SELECT * FROM manager_profiles WHERE user_id = ?', [user.id]);
    const clients = all<Record<string, string | number>>(
      db,
      `SELECT id, reference, status, product_code, created_at FROM requests
        WHERE manager_id = ? ORDER BY created_at DESC LIMIT 25`,
      [user.id],
    );
    return { profile, requests: clients };
  });

  app.post('/api/manager/profile', async (request) => {
    const user = requireRole(request, 'manager');
    const body = z
      .object({ businessName: z.string().trim().min(2).max(160), bio: z.string().trim().max(1000).optional() })
      .parse(request.body ?? {});
    update(db, 'manager_profiles', 'user_id', user.id, {
      business_name: body.businessName,
      bio: body.bio ?? '',
      updated_at: nowIso(),
    });
    return { saved: true };
  });

  app.get('/api/manager/requests', async (request) => {
    const user = requireRole(request, 'manager');
    const rows = all<Record<string, string | number>>(
      db,
      `SELECT r.id, r.reference, r.status, r.product_code, r.quantity, r.delivery_location, r.created_at,
              r.spec_json, u.full_name AS customer_name,
              q.id AS quote_id, q.version, q.status AS quote_status, q.client_total_cents, q.expires_at,
              o.id AS order_id, o.reference AS order_reference, o.stage
         FROM requests r
         JOIN users u ON u.id = r.customer_id
         LEFT JOIN quotes q ON q.id = (SELECT id FROM quotes WHERE request_id = r.id ORDER BY version DESC LIMIT 1)
         LEFT JOIN orders o ON o.quote_id = q.id
        WHERE r.manager_id = ? ORDER BY r.created_at DESC LIMIT 50`,
      [user.id],
    );
    return rows.map((row) => ({
      id: row.id,
      reference: row.reference,
      status: row.status,
      product: row.product_code,
      quantity: row.quantity,
      delivery_location: row.delivery_location,
      created_at: row.created_at,
      spec: JSON.parse(String(row.spec_json)),
      // Privacy: first name only until the payment is verified (or the manager originated
      // the client). This list is pre-payment by definition.
      customer_first_name: String(row.customer_name ?? '').split(/\s+/)[0] ?? '',
      quote: row.quote_id
        ? {
            id: row.quote_id,
            version: row.version,
            status: row.quote_status,
            total_cents: row.client_total_cents,
            expires_at: row.expires_at,
            public_token: sealPublicToken(String(row.quote_id), config.callbackSecret),
          }
        : null,
      order: row.order_id ? { id: row.order_id, reference: row.order_reference, stage: row.stage } : null,
    }));
  });

  app.get('/api/manager/requests/:id', async (request) => {
    const user = requireRole(request, 'manager');
    const { id } = request.params as { id: string };
    const row = loadRequest(db, id);
    if (!row || row.manager_id !== user.id) throw notFound('Request not found');
    const customer = get<{ full_name: string; origin_manager_id: string | null }>(db, 'SELECT full_name, origin_manager_id FROM users WHERE id = ?', [row.customer_id]);
    const quotes = all<Record<string, string | number>>(db, 'SELECT id, version, status, production_cost_cents, markup_cents, client_total_cents, expires_at FROM quotes WHERE request_id = ? ORDER BY version DESC', [id]);
    return {
      id: row.id,
      reference: row.reference,
      status: row.status,
      product: row.product_code,
      spec: parseSpec(row.spec_json),
      quantity: row.quantity,
      delivery_location: row.delivery_location,
      notes: row.notes,
      target_date: row.target_date,
      created_at: row.created_at,
      customer: {
        first_name: (customer?.full_name ?? '').split(/\s+/)[0] ?? '',
        is_origin_client: customer?.origin_manager_id === user.id,
      },
      quotes,
    };
  });

  app.get('/api/manager/printers', async (request) => {
    const user = requireRole(request, 'manager');
    const query = z.object({ requestId: z.string() }).parse(request.query ?? {});
    const row = loadRequest(db, query.requestId);
    if (!row || row.manager_id !== user.id) throw notFound('Request not found');
    return eligiblePrinters(db, parseSpec(row.spec_json));
  });

  app.post('/api/manager/requests/:id/quote-preview', async (request) => {
    const user = requireRole(request, 'manager');
    const { id } = request.params as { id: string };
    const body = z
      .object({ printerId: z.string().min(3), markupCents: z.coerce.number().int().min(0), readyBy: z.string().datetime().optional() })
      .parse(request.body ?? {});
    const preview = previewQuote(db, {
      requestId: id,
      managerId: user.id,
      printerId: body.printerId,
      markupCents: body.markupCents,
      readyBy: body.readyBy ?? null,
    });
    return preview;
  });

  app.post('/api/manager/requests/:id/quotes', async (request, reply) => {
    const user = requireRole(request, 'manager');
    const { id } = request.params as { id: string };
    const body = z
      .object({
        printerId: z.string().min(3),
        markupCents: z.coerce.number().int().min(0),
        expiresInHours: z.coerce.number().int().min(1).max(168).optional(),
        readyBy: z.string().datetime().optional(),
      })
      .parse(request.body ?? {});
    const result = sendQuote(db, {
      requestId: id,
      managerId: user.id,
      printerId: body.printerId,
      markupCents: body.markupCents,
      expiresInHours: body.expiresInHours,
      readyBy: body.readyBy ?? null,
    });
    return reply.status(201).send({ ...result, public_token: sealPublicToken(result.quoteId, config.callbackSecret) });
  });

  app.get('/api/manager/quotes/:id', async (request) => {
    const user = requireRole(request, 'manager');
    const { id } = request.params as { id: string };
    const quote = get<{ manager_id: string }>(db, 'SELECT manager_id FROM quotes WHERE id = ?', [id]);
    if (!quote || quote.manager_id !== user.id) throw notFound('Quote not found');
    return quoteView(db, id, 'manager');
  });

  app.get('/api/manager/orders', async (request) => {
    const user = requireRole(request, 'manager');
    const rows = all<{ id: string }>(db, 'SELECT id FROM orders WHERE manager_id = ? ORDER BY created_at DESC LIMIT 50', [user.id]);
    return rows
      .map((row) => loadOrder(db, row.id))
      .filter((row): row is NonNullable<typeof row> => Boolean(row))
      .map((row) => orderDetail(db, row, { user }));
  });

  app.get('/api/manager/orders/:id', async (request) => {
    const user = requireRole(request, 'manager');
    const { id } = request.params as { id: string };
    const order = loadOrder(db, id);
    if (!order || order.manager_id !== user.id) throw notFound('Order not found');
    return { ...orderDetail(db, order, { user }), terms: getOrderTerms(db, id) };
  });

  app.post('/api/manager/orders/:id/offers', async (request, reply) => {
    const user = requireRole(request, 'manager');
    const { id } = request.params as { id: string };
    const body = z
      .object({ printerId: z.string().min(3), expiresInHours: z.coerce.number().int().min(1).max(72).optional() })
      .parse(request.body ?? {});
    const result = offerAssignment(db, {
      orderId: id,
      manager: user,
      printerId: body.printerId,
      expiresInHours: body.expiresInHours,
    });
    return reply.status(201).send(result);
  });

  app.post('/api/manager/orders/:id/actions', async (request, reply) => {
    const user = requireRole(request, 'manager');
    const { id } = request.params as { id: string };
    const body = z
      .object({
        action: z.enum(['quality_passed', 'quality_failed', 'dispatch', 'artwork_approved', 'raise_dispute']),
        expectedRevision: z.coerce.number().int().min(0),
        reason: z.string().max(1000).optional(),
      })
      .parse(request.body ?? {});
    const order = loadOrder(db, id);
    if (!order || order.manager_id !== user.id) throw notFound('Order not found');
    const result = applyOrderAction({
      db,
      order,
      user,
      action: body.action,
      expectedRevision: body.expectedRevision,
      reason: body.reason,
    });
    return reply.send({
      stage: result.stage,
      revision: result.revision,
      message: result.message,
      handover_code: result.handoverCode ?? null,
      order: orderDetail(db, result.order, { user }),
    });
  });

  app.get('/api/manager/orders/:id/artwork', async (request) => {
    const user = requireRole(request, 'manager');
    const { id } = request.params as { id: string };
    const order = loadOrder(db, id);
    if (!order || order.manager_id !== user.id) throw notFound('Order not found');
    return listArtwork(db, id, user);
  });

  app.post('/api/manager/artwork/:fileId/review', async (request) => {
    const user = requireRole(request, 'manager');
    const { fileId } = request.params as { fileId: string };
    const body = z
      .object({ decision: z.enum(['approve', 'changes', 'reject']), note: z.string().max(1000).optional() })
      .parse(request.body ?? {});
    return reviewArtwork(db, { fileId, manager: user, decision: body.decision, note: body.note });
  });

  app.get('/api/manager/earnings', async (request) => {
    const user = requireRole(request, 'manager');
    const rows = all<Record<string, string | number>>(
      db,
      `SELECT o.id AS order_id, o.reference, o.stage, f.manager_payout_cents, f.client_total_cents,
              p.status AS payout_status, p.released_at, p.amount_cents AS payout_amount_cents
         FROM orders o
         JOIN quote_financials f ON f.quote_id = o.quote_id
         LEFT JOIN payouts p ON p.order_id = o.id AND p.party = 'manager'
        WHERE o.manager_id = ? ORDER BY o.created_at DESC LIMIT 100`,
      [user.id],
    );
    const totals = rows.reduce<{ earned_cents: number; paid_cents: number; due_cents: number }>(
      (acc, row) => {
        acc.earned_cents += Number(row.manager_payout_cents ?? 0);
        if (row.payout_status === 'paid') acc.paid_cents += Number(row.payout_amount_cents ?? 0);
        if (row.payout_status === 'due') acc.due_cents += Number(row.payout_amount_cents ?? 0);
        return acc;
      },
      { earned_cents: 0, paid_cents: 0, due_cents: 0 },
    );
    return { totals, rows };
  });

  app.get('/api/manager/clients', async (request) => {
    const user = requireRole(request, 'manager');
    const rows = all<Record<string, string | number>>(
      db,
      `SELECT u.id, u.full_name, u.phone, u.email, u.created_at
         FROM users u WHERE u.origin_manager_id = ? ORDER BY u.created_at DESC LIMIT 100`,
      [user.id],
    );
    return rows;
  });

  app.post('/api/manager/clients', async (request, reply) => {
    const user = requireRole(request, 'manager');
    const body = z
      .object({ email: z.string().email(), fullName: z.string().trim().min(2).max(120), phone: z.string().trim().max(30).optional() })
      .parse(request.body ?? {});
    const emailNormalized = body.email.trim().toLowerCase();
    const existing = get<{ id: string }>(db, 'SELECT id FROM users WHERE email_normalized = ?', [emailNormalized]);
    if (existing) {
      throw new AppError(409, 'client_exists', 'That person already has a Printy account. Share the request instead.', {
        email: 'This email already has an account',
      });
    }
    // A manager may record a client they own; the client still registers to use the app.
    const id = `invite_${Date.now().toString(36)}`;
    insert(db, 'audit_log', {
      id,
      actor_id: user.id,
      action: 'client.invite_recorded',
      entity_type: 'user',
      entity_id: null,
      reason: `Invited ${body.fullName}`,
      metadata_json: JSON.stringify({ email: body.email, phone: body.phone ?? null }),
      created_at: nowIso(),
    });
    return reply.status(201).send({
      invited: true,
      note: 'Ask them to sign up with this email; they will be linked to you as their manager.',
      email: body.email,
    });
  });

  function getOrderTerms(dbRef: typeof db, orderId: string) {
    const row = get<{ snapshot_json: string; hash: string; accepted_at: string }>(
      dbRef,
      'SELECT snapshot_json, hash, accepted_at FROM order_terms WHERE order_id = ?',
      [orderId],
    );
    if (!row) return null;
    return { ...(JSON.parse(row.snapshot_json) as Record<string, unknown>), hash: row.hash, accepted_at: row.accepted_at };
  }
}
