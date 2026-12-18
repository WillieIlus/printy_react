import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/env.js';
import { makeHarness, paidOrder, signInAs, type Harness } from './harness.js';

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.close();
});

describe('payment verification', () => {
  it('never marks an order paid on an amount mismatch', async () => {
    const fixture = await paidOrder(h, { pay: false });
    const started = await fixture.customer.post(`/api/customer/orders/${fixture.orderId}/payment/start`, {
      phone: '0712345678',
    });
    const attempt = (started.json() as { attemptId: string }).attemptId;

    const result = await fixture.customer.post(`/api/dev/payments/${attempt}/simulate`, { outcome: 'wrong_amount' });
    expect(result.statusCode).toBe(200);
    expect((result.json() as { state: string }).state).toBe('needs_review');

    const payment = h.db
      .prepare('SELECT state, amount_cents FROM payments WHERE order_id = ?')
      .get(fixture.orderId) as { state: string };
    expect(payment.state).toBe('needs_review');
    expect(fixture.stage()).toBe('awaiting_payment');

    // An operator decides, with a reason, and the decision is audited.
    const payments = await fixture.ops.get('/api/ops/payments?state=needs_review');
    const row = (payments.json() as Array<{ id: string; order_reference: string }>).find(
      (entry) => entry.order_reference === (h.db.prepare('SELECT reference FROM orders WHERE id = ?').get(fixture.orderId) as { reference: string }).reference,
    );
    if (!row) throw new Error('payment not listed for review');
    const resolved = await fixture.ops.post(`/api/ops/payments/${row.id}/resolve`, {
      decision: 'verify',
      reason: 'Confirmed on the M-Pesa statement (test evidence)',
    });
    expect(resolved.statusCode).toBe(200);
    expect(fixture.stage()).toBe('awaiting_artwork');

    const audit = await fixture.ops.get('/api/ops/audit');
    expect(audit.body).toContain('payment.review.verify');
  });

  it('treats a replayed callback for the same reference as a duplicate, not a second payment', async () => {
    const fixture = await paidOrder(h);
    const payment = h.db.prepare('SELECT id, provider_ref FROM payments WHERE order_id = ?').get(fixture.orderId) as {
      id: string;
      provider_ref: string;
    };
    const attempts = h.db.prepare('SELECT provider_ref FROM payment_attempts WHERE payment_id = ?').all(payment.id) as Array<{
      provider_ref: string;
    }>;
    const ref = attempts[0]?.provider_ref;
    if (!ref) throw new Error('no attempt');

    const paymentService = await import('../src/payments/service.js');
    const { simulatorProvider } = await import('../src/app.js');
    const payload = paymentService.simulatorCallbackPayload({
      providerRef: ref,
      expectedAmountCents: 0,
      outcome: 'success',
    });
    const provider = simulatorProvider(h.config);
    const first = paymentService.applyProviderEvidence(h.db, provider, { rawBody: payload, signature: provider.sign(payload) });
    expect(first.duplicate).toBe(true);
    expect(first.state).toBe('verified');
    expect(fixture.stage()).toBe('awaiting_artwork');
  });

  it('refuses an attempt with an unusable phone number', async () => {
    const customer = await signInAs(h.app, 'customer@printy.test');
    const fixture = await paidOrder(h, { pay: false });
    const response = await fixture.customer.post(`/api/customer/orders/${fixture.orderId}/payment/start`, {
      phone: 'not-a-phone',
    });
    expect(response.statusCode).toBe(400);
    expect(customer.agent).toBeTruthy();
  });

  it('fails closed when payments are disabled', async () => {
    const disabled = await makeHarness({ paymentsMode: 'disabled' });
    try {
      const fixture = await paidOrder(disabled, { pay: false });
      const started = await fixture.customer.post(`/api/customer/orders/${fixture.orderId}/payment/start`, {
        phone: '0712345678',
      });
      expect(started.statusCode).toBe(503);
      expect((started.json() as { error: { message: string } }).error.message).toContain('Nothing has been charged');

      const simulated = await fixture.customer.post('/api/dev/payments/anything/simulate', { outcome: 'success' });
      expect(simulated.statusCode).toBe(404);
    } finally {
      await disabled.close();
    }
  }, 30_000);

  it('forces the simulator off in a production configuration', () => {
    const production = loadConfig({ env: 'production', isProduction: true, dataDir: h.config.dataDir });
    expect(production.paymentsMode).toBe('disabled');
    expect(production.isProduction).toBe(true);
  });

  it('runs sweeps in place of a queue for expiring attempts', async () => {
    const fixture = await paidOrder(h, { pay: false });
    const started = await fixture.customer.post(`/api/customer/orders/${fixture.orderId}/payment/start`, {
      phone: '0712345678',
    });
    const attemptId = (started.json() as { attemptId: string }).attemptId;
    h.db
      .prepare('UPDATE payment_attempts SET expires_at = ? WHERE id = ?')
      .run(new Date(Date.now() - 60_000).toISOString(), attemptId);

    const { runSweeps } = await import('../src/workers/sweeps.js');
    const result = runSweeps(h.db);
    expect(result.attempts).toBeGreaterThanOrEqual(1);

    const attempt = h.db.prepare('SELECT state FROM payment_attempts WHERE id = ?').get(attemptId) as { state: string };
    expect(attempt.state).toBe('expired');
  });
});
