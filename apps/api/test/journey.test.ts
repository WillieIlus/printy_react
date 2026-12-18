import { afterAll, beforeAll, expect, it } from 'vitest';
import { Client, makeHarness, multipartFile, pdfBytes, signInAs, type Harness } from './harness.js';

/**
 * The full vertical slice, end to end, over HTTP only:
 * request → manager quote → customer accept → server-verified payment → artwork approval
 * → printer assignment → production → QA → dispatch → receipt → payout release and payment.
 *
 * Everything asserts through the public API, so a change that breaks authorisation or a
 * money invariant fails here rather than in a UI.
 */
let h: Harness;

beforeAll(async () => {
  h = await makeHarness();
});

afterAll(async () => {
  await h.close();
});

it('carries an order from request to paid payout', async () => {
  const customer = await signInAs(h.app, 'customer@printy.test');
  const manager = await signInAs(h.app, 'manager@printy.test');
  const printer = await signInAs(h.app, 'printer@printy.test');
  const ops = await signInAs(h.app, 'ops@printy.test');
  const managerId = manager.agent?.userId as string;

  // 1. Customer asks for a quote.
  const created = await customer.post('/api/customer/requests', {
    spec: {
      productCode: 'flyers-a5',
      paperCode: 'gloss',
      gsm: 130,
      sides: 2,
      quantity: 1000,
      finishing: ['cutting'],
      speed: 'standard',
    },
    deliveryLocation: 'Kilimani, Nairobi',
    notes: 'Weekend opening menus.',
    managerId,
    idempotencyKey: 'journey-request-1',
  });
  expect(created.statusCode, created.body).toBe(201);
  const requestBody = created.json() as { id: string; reference: string };
  expect(requestBody.reference).toMatch(/^REQ-/);

  // Replaying the same idempotency key must not create a second request.
  const replay = await customer.post('/api/customer/requests', {
    spec: {
      productCode: 'flyers-a5',
      paperCode: 'gloss',
      gsm: 130,
      sides: 2,
      quantity: 1000,
      finishing: ['cutting'],
      speed: 'standard',
    },
    deliveryLocation: 'Kilimani, Nairobi',
    notes: 'Weekend opening menus.',
    managerId,
    idempotencyKey: 'journey-request-1',
  });
  expect((replay.json() as { id: string }).id).toBe(requestBody.id);

  // 2. Manager sees it, prices it against a printer's rate card, sends a versioned quote.
  const inbox = await manager.get('/api/manager/requests');
  expect(inbox.statusCode).toBe(200);
  const mine = (inbox.json() as Array<{ id: string; customer_first_name: string }>).find((row) => row.id === requestBody.id);
  expect(mine).toBeTruthy();
  // Pre-payment privacy: the list must not include a surname.
  expect(mine?.customer_first_name).not.toContain(' ');

  const eligible = (await manager
    .get(`/api/manager/printers?requestId=${requestBody.id}`)
    .then((r) => r.json() as Array<{ printerId: string; productionCostCents: number }>))[0];
  if (!eligible) throw new Error('no eligible printer');
  // The printer list is manager-only and exposes a payout-equivalent cost, never a shop name
  // to anyone else. The manager prices from it.
  const preview = await manager.post(`/api/manager/requests/${requestBody.id}/quote-preview`, {
    printerId: eligible.printerId,
    markupCents: 250_000,
  });
  expect(preview.statusCode).toBe(200);
  const previewBody = preview.json() as { productionCostCents: number; clientTotalCents: number; tier: string };
  expect(previewBody.clientTotalCents).toBeGreaterThan(previewBody.productionCostCents);

  const quoteResponse = await manager.post(`/api/manager/requests/${requestBody.id}/quotes`, {
    printerId: eligible.printerId,
    markupCents: 250_000,
  });
  expect(quoteResponse.statusCode).toBe(201);
  const quote = quoteResponse.json() as { quoteId: string; version: number; clientTotalCents: number; public_token: string };

  // The public quote link must show a total but never the production cost or split.
  const publicQuote = await new Client(h.app).get(`/api/public/quotes/${quote.public_token}`);
  expect(publicQuote.statusCode).toBe(200);
  const publicBody = publicQuote.body;
  expect(JSON.parse(publicBody).total_cents).toBe(quote.clientTotalCents);
  expect(publicBody).not.toContain('production_cost');
  expect(publicBody).not.toContain('manager_payout');
  expect(publicBody).not.toContain('shop_payout');

  // 3. Customer accepts the exact version they saw.
  const staleAccept = await customer.post(`/api/customer/quotes/${quote.quoteId}/accept`, {
    expectedVersion: quote.version + 7,
  });
  expect(staleAccept.statusCode).toBe(409);

  const accepted = await customer.post(`/api/customer/quotes/${quote.quoteId}/accept`, {
    expectedVersion: quote.version,
    idempotencyKey: 'journey-accept-1',
  });
  expect(accepted.statusCode).toBe(200);
  const order = accepted.json() as { orderId: string; reference: string; totalCents: number };
  expect(order.totalCents).toBe(quote.clientTotalCents);

  // Terms snapshot must exist and be hash-stable.
  const termsRow = h.db
    .prepare('SELECT snapshot_json, hash FROM order_terms WHERE order_id = ?')
    .get(order.orderId) as { snapshot_json: string; hash: string };
  expect(JSON.parse(termsRow.snapshot_json).total_cents).toBe(quote.clientTotalCents);
  expect(termsRow.hash).toHaveLength(64);

  // 4. Payment: nothing moves to paid without signed provider evidence.
  const started = await customer.post(`/api/customer/orders/${order.orderId}/payment/start`, { phone: '0712 345 678' });
  expect(started.statusCode).toBe(201);
  const attempt = started.json() as { attemptId: string; state: string };

  const unpaidOffer = await manager.post(`/api/manager/orders/${order.orderId}/offers`, { printerId: printer.agent?.userId });
  expect(unpaidOffer.statusCode).toBe(409);

  // A forged callback without a valid signature is rejected.
  const forged = await h.app.inject({
    method: 'POST',
    url: '/api/payments/callback',
    payload: { provider_ref: 'forged', result: 'success' },
    headers: { 'x-printy-signature': 'nope' },
  });
  expect(forged.statusCode).toBe(403);
  expect((forged.json() as { error: { code: string } }).error.code).toMatch(/signature/);

  const paid = await customer.post(`/api/dev/payments/${attempt.attemptId}/simulate`, { outcome: 'success' });
  expect(paid.statusCode).toBe(200);
  expect((paid.json() as { state: string }).state).toBe('verified');

  let detail = (await customer.get(`/api/customer/orders/${order.orderId}`)).json() as {
    stage: string;
    revision: number;
    allowed_actions: string[];
  };
  expect(detail.stage).toBe('awaiting_artwork');

  // 5. Artwork: uploaded, then approved by the manager, which unlocks production.
   const upload = multipartFile('menu-flyer.pdf', 'application/pdf', pdfBytes('journey'));
  const uploaded = await customer.postRaw(`/api/customer/artwork?orderId=${order.orderId}`, upload.body, {
    'content-type': upload.contentType,
  });
  expect(uploaded.statusCode).toBe(201);
  const file = uploaded.json() as { id: string };

  // An executable renamed as a PDF is rejected by magic-byte checks.
  const fake = multipartFile('evil.pdf', 'application/pdf', Buffer.from('MZ\x90\x00not a pdf'));
  const rejected = await customer.postRaw(`/api/customer/artwork?orderId=${order.orderId}`, fake.body, {
    'content-type': fake.contentType,
  });
  expect(rejected.statusCode).toBe(415);

  const reviewed = await manager.post(`/api/manager/artwork/${file.id}/review`, { decision: 'approve' });
  expect(reviewed.statusCode).toBe(200);

  detail = (await customer.get(`/api/customer/orders/${order.orderId}`)).json() as typeof detail;
  expect(detail.stage).toBe('ready_to_start');

  // 6. Manager offers the job; the printer accepts and produces it.
  const offer = await manager.post(`/api/manager/orders/${order.orderId}/offers`, { printerId: printer.agent?.userId });
  expect(offer.statusCode).toBe(201);
  const assignmentId = (offer.json() as { assignmentId: string }).assignmentId;

  const acceptedOffer = await printer.post(`/api/printer/offers/${assignmentId}/respond`, { decision: 'accept' });
  expect(acceptedOffer.statusCode).toBe(200);

  let revision = (acceptedOffer.json() as { revision: number }).revision;
  const step = async (action: string): Promise<{ stage: string; revision: number; handover_code?: string }> => {
    const response = await printer.post(
      `/api/printer/orders/${order.orderId}/actions`,
      { action, expectedRevision: revision, idempotencyKey: `journey-${action}-${revision}` },
    );
    expect(response.statusCode, `${action}: ${response.body}`).toBe(200);
    const body = response.json() as { stage: string; revision: number; handover_code?: string };
    revision = body.revision;
    return body;
  };

  expect((await step('start_production')).stage).toBe('in_production');
  expect((await step('finish_printing')).stage).toBe('finishing');
  expect((await step('finish_finishing')).stage).toBe('quality_check');
  expect((await step('quality_passed')).stage).toBe('ready_for_dispatch');
  const dispatched = await step('dispatch');
  expect(dispatched.stage).toBe('dispatched');
  const handoverCode = dispatched.handover_code;
  expect(handoverCode).toMatch(/^[A-Z0-9]{6,10}$/);
  if (!handoverCode) throw new Error('dispatch returned no delivery code');

  // A wrong delivery code is refused and counted; the right one closes the loop.
  const wrongCode = `${handoverCode.slice(0, -1)}${handoverCode.endsWith('A') ? 'B' : 'A'}`;
  const wrong = await customer.post(`/api/customer/orders/${order.orderId}/actions`, {
    action: 'confirm_receipt',
    expectedRevision: revision,
    handoverCode: wrongCode,
  });
  expect(wrong.statusCode).toBe(409);

  const received = await customer.post(`/api/customer/orders/${order.orderId}/actions`, {
    action: 'confirm_receipt',
    expectedRevision: revision,
    handoverCode,
  });
  expect(received.statusCode).toBe(200);
  const receivedBody = received.json() as { stage: string; revision: number };
  expect(receivedBody.stage).toBe('delivered');

  // 7. Payouts: released only after the delivery gate, then marked paid with a reference.
  const release = await ops.post(`/api/ops/orders/${order.orderId}/payouts/release`, { reason: 'Delivered and accepted' });
  expect(release.statusCode).toBe(200);
  const payouts = (release.json() as { payouts: Array<{ id: string; party: string; amount_cents: number; status: string }> }).payouts;
  expect(payouts.map((p) => p.party).sort()).toEqual(['manager', 'printer']);
  const components = payouts.reduce((sum, p) => sum + p.amount_cents, 0);
  const financials = h.db
    .prepare('SELECT shop_payout_cents, manager_payout_cents, platform_fee_cents, client_total_cents FROM quote_financials WHERE quote_id = ?')
    .get((accepted.json() as { orderId: string } & { quoteId?: string }).orderId ? quote.quoteId : '') as {
    shop_payout_cents: number;
    manager_payout_cents: number;
    platform_fee_cents: number;
    client_total_cents: number;
  };
  expect(financials.shop_payout_cents + financials.manager_payout_cents + financials.platform_fee_cents).toBe(
    financials.client_total_cents,
  );
  expect(components).toBeLessThanOrEqual(order.totalCents);

  const printerPayout = payouts.find((p) => p.party === 'printer');
  if (!printerPayout) throw new Error('missing printer payout');
  const paidOut = await ops.post(`/api/ops/payouts/${printerPayout.id}/paid`, { reference: 'MPESA-TEST-0001' });
  expect(paidOut.statusCode).toBe(200);

  // Releasing twice must not duplicate balances.
  const releaseAgain = await ops.post(`/api/ops/orders/${order.orderId}/payouts/release`, { reason: 'Retry' });
  expect(releaseAgain.statusCode).toBe(200);
  const again = releaseAgain.json() as { alreadyReleased: boolean; payouts: Array<{ id: string }> };
  expect(again.alreadyReleased).toBe(true);
  expect(again.payouts.map((p) => p.id).sort()).toEqual(payouts.map((p) => p.id).sort());

  // 8. Customer view: no internal money split, ever.
  const finalView = (await customer.get(`/api/customer/orders/${order.orderId}`)).body;
  expect(finalView).not.toContain('shop_payout');
  expect(finalView).not.toContain('manager_payout');
  expect(finalView).not.toContain('platform_fee');
}, 60_000);
