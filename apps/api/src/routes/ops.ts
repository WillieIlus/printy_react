import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { DEFAULT_FEE_POLICY, payoutEligible } from '@printy/domain';
import type { AppContext } from '../app.js';
import { all, get, insert, run, update } from '../db/index.js';
import { AppError, conflict, notFound } from '../lib/errors.js';
import { newId } from '../lib/ids.js';
import { nowIso } from '../lib/time.js';
import { requireRole } from './helpers.js';
import { applyOrderAction, loadOrder, orderDetail } from '../services/orders.js';
import { resolveNeedsReview } from '../payments/service.js';
import { listPayoutsForOrder, markPayoutPaid, recordPayoutFailure, releasePayouts } from '../services/payouts.js';
import { recordAudit } from '../services/events.js';

export async function registerOpsRoutes(app: FastifyInstance, context: AppContext): Promise<void> {
  const { db, config } = context;

  app.get('/api/ops/dashboard', async (request) => {
    requireRole(request, 'ops');
    const counts = all<{ stage: string; n: number }>(db, 'SELECT stage, COUNT(*) AS n FROM orders GROUP BY stage');
    const gmv = get<{ total: number }>(db, "SELECT COALESCE(SUM(total_cents), 0) AS total FROM orders WHERE payment_state = 'verified'");
    const fees = get<{ total: number }>(
      db,
      `SELECT COALESCE(SUM(f.platform_fee_cents), 0) AS total
         FROM orders o JOIN quote_financials f ON f.quote_id = o.quote_id WHERE o.payment_state = 'verified'`,
    );
    const payoutDue = get<{ total: number }>(db, "SELECT COALESCE(SUM(amount_cents), 0) AS total FROM payouts WHERE status = 'due'");
    const needsReview = get<{ n: number }>(db, "SELECT COUNT(*) AS n FROM payments WHERE state = 'needs_review'");
    const disputes = get<{ n: number }>(db, "SELECT COUNT(*) AS n FROM disputes WHERE status IN ('open','reviewing')");
    const pendingVerifications = get<{ n: number }>(
      db,
      `SELECT (SELECT COUNT(*) FROM manager_profiles WHERE verification_status = 'pending')
            + (SELECT COUNT(*) FROM printer_profiles WHERE verification_status = 'pending') AS n`,
    );
    const openOffers = get<{ n: number }>(db, "SELECT COUNT(*) AS n FROM assignments WHERE status = 'offered'");
    return {
      orders_by_stage: counts,
      gmv_cents: gmv?.total ?? 0,
      platform_fee_cents: fees?.total ?? 0,
      payout_due_cents: payoutDue?.total ?? 0,
      payments_needs_review: needsReview?.n ?? 0,
      disputes_open: disputes?.n ?? 0,
      verifications_pending: pendingVerifications?.n ?? 0,
      offers_open: openOffers?.n ?? 0,
      release_gate: config.releaseGate,
    };
  });

  app.get('/api/ops/verifications', async (request) => {
    requireRole(request, 'ops');
    const managers = all<Record<string, string | number>>(
      db,
      `SELECT 'manager' AS kind, u.id, u.full_name, u.email, mp.business_name, mp.verification_status, mp.created_at
         FROM users u JOIN manager_profiles mp ON mp.user_id = u.id ORDER BY mp.created_at DESC`,
    );
    const printers = all<Record<string, string | number>>(
      db,
      `SELECT 'printer' AS kind, u.id, u.full_name, u.email, pp.shop_name AS business_name, pp.verification_status,
              pp.live_status, pp.created_at
         FROM users u JOIN printer_profiles pp ON pp.user_id = u.id ORDER BY pp.created_at DESC`,
    );
    return [...managers, ...printers];
  });

  app.post('/api/ops/verifications/:userId', async (request) => {
    const ops = requireRole(request, 'ops');
    const { userId } = request.params as { userId: string };
    const body = z
      .object({ decision: z.enum(['verify', 'reject']), reason: z.string().trim().min(3).max(500) })
      .parse(request.body ?? {});
    const manager = get<{ user_id: string }>(db, 'SELECT user_id FROM manager_profiles WHERE user_id = ?', [userId]);
    const printer = get<{ user_id: string }>(db, 'SELECT user_id FROM printer_profiles WHERE user_id = ?', [userId]);
    const status = body.decision === 'verify' ? 'verified' : 'rejected';
    if (manager) {
      update(db, 'manager_profiles', 'user_id', userId, {
        verification_status: status,
        verified_by: ops.id,
        verified_at: nowIso(),
        rejection_reason: body.decision === 'reject' ? body.reason : null,
        updated_at: nowIso(),
      });
    } else if (printer) {
      update(db, 'printer_profiles', 'user_id', userId, {
        verification_status: status,
        verified_by: ops.id,
        verified_at: nowIso(),
        rejection_reason: body.decision === 'reject' ? body.reason : null,
        updated_at: nowIso(),
      });
    } else {
      throw notFound('Profile not found');
    }
    recordAudit(db, {
      actorId: ops.id,
      action: `verification.${body.decision}`,
      entityType: 'user',
      entityId: userId,
      reason: body.reason,
    });
    return { status };
  });

  app.get('/api/ops/orders', async (request) => {
    requireRole(request, 'ops');
    const query = z
      .object({ stage: z.string().optional(), limit: z.coerce.number().int().min(1).max(100).default(50) })
      .parse(request.query ?? {});
    const rows = query.stage
      ? all<{ id: string }>(db, 'SELECT id FROM orders WHERE stage = ? ORDER BY created_at DESC LIMIT ?', [query.stage, query.limit])
      : all<{ id: string }>(db, 'SELECT id FROM orders ORDER BY created_at DESC LIMIT ?', [query.limit]);
    return rows
      .map((row) => loadOrder(db, row.id))
      .filter((row): row is NonNullable<typeof row> => Boolean(row))
      .map((row) => orderDetail(db, row, { user: { id: 'ops', role: 'ops', fullName: 'Ops', email: '' } }));
  });

  app.get('/api/ops/orders/:id', async (request) => {
    const ops = requireRole(request, 'ops');
    const { id } = request.params as { id: string };
    const order = loadOrder(db, id);
    if (!order) throw notFound('Order not found');
    recordAudit(db, { actorId: ops.id, action: 'order.view', entityType: 'order', entityId: id, reason: 'ops review' });
    const terms = get<{ snapshot_json: string; hash: string; accepted_at: string }>(
      db,
      'SELECT snapshot_json, hash, accepted_at FROM order_terms WHERE order_id = ?',
      [id],
    );
    return {
      ...orderDetail(db, order, { user: ops }),
      terms: terms ? { ...(JSON.parse(terms.snapshot_json) as Record<string, unknown>), hash: terms.hash } : null,
      payouts: listPayoutsForOrder(db, id),
    };
  });

  app.post('/api/ops/orders/:id/actions', async (request) => {
    const ops = requireRole(request, 'ops');
    const { id } = request.params as { id: string };
    const body = z
      .object({
        action: z.enum(['artwork_waived', 'close', 'cancel', 'resolve_dispute', 'raise_dispute']),
        expectedRevision: z.coerce.number().int().min(0),
        reason: z.string().trim().min(3).max(1000),
      })
      .parse(request.body ?? {});
    const order = loadOrder(db, id);
    if (!order) throw notFound('Order not found');
    const result = applyOrderAction({
      db,
      order,
      user: ops,
      action: body.action,
      expectedRevision: body.expectedRevision,
      reason: body.reason,
    });
    recordAudit(db, {
      actorId: ops.id,
      action: `order.${body.action}`,
      entityType: 'order',
      entityId: id,
      reason: body.reason,
    });
    return { stage: result.stage, revision: result.revision, message: result.message };
  });

  app.post('/api/ops/orders/:id/payouts/release', async (request) => {
    const ops = requireRole(request, 'ops');
    const { id } = request.params as { id: string };
    const body = z.object({ reason: z.string().trim().min(3).max(500) }).parse(request.body ?? {});
    return releasePayouts(db, { orderId: id, opsUserId: ops.id, reason: body.reason, gate: config.releaseGate });
  });

  app.post('/api/ops/payouts/:payoutId/paid', async (request) => {
    const ops = requireRole(request, 'ops');
    const { payoutId } = request.params as { payoutId: string };
    const body = z.object({ reference: z.string().trim().min(2).max(120) }).parse(request.body ?? {});
    return markPayoutPaid(db, { payoutId, opsUserId: ops.id, reference: body.reference });
  });

  app.post('/api/ops/payouts/:payoutId/fail', async (request) => {
    const ops = requireRole(request, 'ops');
    const { payoutId } = request.params as { payoutId: string };
    const body = z.object({ reason: z.string().trim().min(3).max(500) }).parse(request.body ?? {});
    return recordPayoutFailure(db, { payoutId, opsUserId: ops.id, reason: body.reason });
  });

  app.get('/api/ops/payments', async (request) => {
    requireRole(request, 'ops');
    const query = z.object({ state: z.string().optional() }).parse(request.query ?? {});
    return all<Record<string, string | number>>(
      db,
      `SELECT p.id, p.state, p.amount_cents, p.receipt, p.provider_ref, p.created_at, p.updated_at,
              o.reference AS order_reference
         FROM payments p JOIN orders o ON o.id = p.order_id
        ${query.state ? 'WHERE p.state = ?' : ''}
        ORDER BY p.updated_at DESC LIMIT 100`,
      query.state ? [query.state] : [],
    );
  });

  app.post('/api/ops/payments/:id/resolve', async (request) => {
    const ops = requireRole(request, 'ops');
    const { id } = request.params as { id: string };
    const body = z
      .object({ decision: z.enum(['verify', 'reject']), reason: z.string().trim().min(3).max(500) })
      .parse(request.body ?? {});
    const state = resolveNeedsReview(db, { paymentId: id, opsUserId: ops.id, decision: body.decision, reason: body.reason });
    return { state };
  });

  app.get('/api/ops/audit', async (request) => {
    requireRole(request, 'ops');
    return all<Record<string, string | number>>(
      db,
      'SELECT id, actor_id, action, entity_type, entity_id, reason, created_at FROM audit_log ORDER BY created_at DESC LIMIT 200',
    );
  });

  app.get('/api/ops/policies', async (request) => {
    requireRole(request, 'ops');
    return all<Record<string, string | number>>(db, 'SELECT * FROM fee_policies ORDER BY created_at DESC');
  });

  app.post('/api/ops/policies', async (request, reply) => {
    const ops = requireRole(request, 'ops');
    const body = z
      .object({
        version: z.string().trim().min(3).max(40),
        minMarkupMultiple: z.coerce.number().min(1.01).max(3).default(DEFAULT_FEE_POLICY.minMarkupMultiple),
        tiers: z
          .array(
            z.object({
              maxProductionCents: z.coerce.number().int().nullable(),
              shopFloorMultiple: z.coerce.number().min(1).max(2),
              managerCommissionCap: z.coerce.number().min(0.05).max(0.95),
              maxClientMultiple: z.coerce.number().min(1.1).max(5),
            }),
          )
          .min(1)
          .max(5),
        reason: z.string().trim().min(3).max(500),
      })
      .parse(request.body ?? {});
    const existing = get<{ id: string }>(db, 'SELECT id FROM fee_policies WHERE version = ?', [body.version]);
    if (existing) throw conflict('version_exists', 'That policy version already exists');
    const id = newId('fpy');
    insert(db, 'fee_policies', {
      id,
      version: body.version,
      tiers_json: JSON.stringify(body.tiers),
      min_markup_multiple: body.minMarkupMultiple,
      created_by: ops.id,
      created_at: nowIso(),
    });
    recordAudit(db, {
      actorId: ops.id,
      action: 'policy.publish',
      entityType: 'fee_policy',
      entityId: id,
      reason: body.reason,
      metadata: { version: body.version },
    });
    return reply.status(201).send({ id, version: body.version });
  });

  app.get('/api/ops/disputes', async (request) => {
    requireRole(request, 'ops');
    return all<Record<string, string | number>>(
      db,
      `SELECT d.id, d.order_id, o.reference AS order_reference, d.reason, d.status, d.created_at
         FROM disputes d JOIN orders o ON o.id = d.order_id ORDER BY d.created_at DESC`,
    );
  });

  app.post('/api/ops/disputes/:id/resolve', async (request) => {
    const ops = requireRole(request, 'ops');
    const { id } = request.params as { id: string };
    const body = z
      .object({ outcome: z.enum(['complete', 'cancel']), resolution: z.string().trim().min(5).max(1000) })
      .parse(request.body ?? {});
    const dispute = get<{ order_id: string }>(db, 'SELECT order_id FROM disputes WHERE id = ?', [id]);
    if (!dispute) throw notFound('Dispute not found');
    update(db, 'disputes', 'id', id, {
      status: 'resolved',
      resolution: body.resolution,
      decided_by: ops.id,
      decided_at: nowIso(),
    });
    const order = loadOrder(db, dispute.order_id);
    if (!order) throw notFound('Order not found');
    applyOrderAction({
      db,
      order,
      user: ops,
      action: body.outcome === 'complete' ? 'resolve_dispute' : 'cancel',
      expectedRevision: order.revision,
      reason: body.resolution,
    });
    recordAudit(db, {
      actorId: ops.id,
      action: `dispute.${body.outcome}`,
      entityType: 'dispute',
      entityId: id,
      reason: body.resolution,
    });
    return { resolved: true };
  });

  app.get('/api/ops/users', async (request) => {
    requireRole(request, 'ops');
    return all<Record<string, string | number>>(
      db,
      'SELECT id, full_name, email, role, status, email_verified_at, created_at FROM users ORDER BY created_at DESC LIMIT 200',
    );
  });

  app.post('/api/ops/users/:id/role', async (request) => {
    const ops = requireRole(request, 'ops');
    const { id } = request.params as { id: string };
    const body = z
      .object({ role: z.enum(['customer', 'manager', 'printer', 'ops']), reason: z.string().trim().min(3).max(500) })
      .parse(request.body ?? {});
    const user = get<{ role: string }>(db, 'SELECT role FROM users WHERE id = ?', [id]);
    if (!user) throw notFound('User not found');
    if (id === ops.id) throw new AppError(400, 'self_change', 'You cannot change your own role');
    run(db, 'UPDATE users SET role = ?, updated_at = ? WHERE id = ?', [body.role, nowIso(), id]);
    recordAudit(db, {
      actorId: ops.id,
      action: 'user.role_change',
      entityType: 'user',
      entityId: id,
      reason: body.reason,
      metadata: { from: user.role, to: body.role },
    });
    return { role: body.role };
  });

  app.get('/api/ops/payouts', async (request) => {
    requireRole(request, 'ops');
    return all<Record<string, string | number>>(
      db,
      `SELECT p.*, o.reference AS order_reference FROM payouts p JOIN orders o ON o.id = p.order_id
        ORDER BY p.created_at DESC LIMIT 200`,
    );
  });

  app.get('/api/ops/eligible-orders', async (request) => {
    requireRole(request, 'ops');
    const rows = all<{ id: string; stage: string }>(
      db,
      "SELECT id, stage FROM orders WHERE payment_state = 'verified' ORDER BY created_at DESC LIMIT 100",
    );
    return rows.map((row) => ({ ...row, releasable: payoutEligible(row.stage as never, config.releaseGate) }));
  });
}
