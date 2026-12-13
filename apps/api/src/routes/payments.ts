import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../app.js';
import { clientIp } from '../app.js';
import { get } from '../db/index.js';
import { AppError, notFound } from '../lib/errors.js';
import { requireRole } from './helpers.js';
import { applyProviderEvidence, loadPaymentForOrder, simulatorCallbackPayload } from '../payments/service.js';
import { loadOrder } from '../services/orders.js';

export async function registerPaymentRoutes(app: FastifyInstance, context: AppContext): Promise<void> {
  const { db, config, provider, limiter } = context;

  /**
   * Provider callback. The only route that can move a payment to verified, and it trusts
   * nothing but the signature and the stored attempt.
   */
  app.post('/api/payments/callback', async (request, reply) => {
    const ip = clientIp(request, config.trustedProxies);
    limiter.hit(`callback:${ip}`, 300, 60_000);
    const signature = String(request.headers['x-printy-signature'] ?? '');
    const result = applyProviderEvidence(db, provider, { rawBody: request.body, signature });
    return reply.send(result);
  });

  /**
   * Development-only driver for the simulator: it builds a signed callback for an attempt,
   * exactly as the provider would, and applies it through the same verification path.
   * It cannot exist in production (paymentsMode is forced to 'disabled' there).
   */
  app.post('/api/dev/payments/:attemptId/simulate', async (request, reply) => {
    if (config.env === 'production' || config.paymentsMode !== 'simulator') {
      throw new AppError(404, 'not_available', 'Simulator is not available on this deployment');
    }
    const user = requireRole(request, 'customer', 'ops');
    const { attemptId } = request.params as { attemptId: string };
    const body = z
      .object({ outcome: z.enum(['success', 'failed', 'cancelled', 'wrong_amount']) })
      .parse(request.body ?? {});

    const attempt = get<{ id: string; payment_id: string; provider_ref: string; expected_amount_cents: number }>(
      db,
      'SELECT id, payment_id, provider_ref, expected_amount_cents FROM payment_attempts WHERE id = ?',
      [attemptId],
    );
    if (!attempt) throw notFound('Payment attempt not found');
    const payment = get<{ customer_id: string; order_id: string }>(db, 'SELECT customer_id, order_id FROM payments WHERE id = ?', [attempt.payment_id]);
    if (!payment) throw notFound('Payment not found');
    if (user.role === 'customer' && payment.customer_id !== user.id) throw notFound('Payment attempt not found');

    const payload = simulatorCallbackPayload({
      providerRef: attempt.provider_ref,
      expectedAmountCents: attempt.expected_amount_cents,
      outcome: body.outcome,
    });
    const signature = provider.sign(payload);
    const result = applyProviderEvidence(db, provider, { rawBody: payload, signature });
    return reply.send(result);
  });

  app.get('/api/payments/by-order/:orderId', async (request) => {
    const user = requireRole(request, 'customer', 'ops');
    const { orderId } = request.params as { orderId: string };
    const order = loadOrder(db, orderId);
    if (!order) throw notFound('Order not found');
    if (user.role === 'customer' && order.customer_id !== user.id) throw notFound('Order not found');
    const payment = loadPaymentForOrder(db, orderId);
    if (!payment) return { payment: null };
    return {
      payment: {
        id: payment.id,
        amount_cents: payment.amount_cents,
        state: payment.state,
        receipt: payment.receipt,
        verified_at: payment.verified_at,
      },
    };
  });
}
