import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { approveArtworkAndOffer, paidOrder, signInAs, type Harness, type OrderFixture } from './harness.js';
import { makeHarness } from './harness.js';

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.close();
});

async function toQualityCheck(fixture: OrderFixture): Promise<number> {
  const assignment = await approveArtworkAndOffer(h, fixture);
  const accepted = await fixture.printer.post(`/api/printer/offers/${assignment.assignmentId}/respond`, { decision: 'accept' });
  expect(accepted.statusCode).toBe(200);
  let revision = (accepted.json() as { revision: number }).revision;
  for (const action of ['start_production', 'finish_printing', 'finish_finishing']) {
    const step = await fixture.printer.post(`/api/printer/orders/${fixture.orderId}/actions`, {
      action,
      expectedRevision: revision,
      idempotencyKey: `${action}-${revision}`,
    });
    expect(step.statusCode, step.body).toBe(200);
    revision = (step.json() as { revision: number }).revision;
  }
  return revision;
}

/** A request with a sent-but-unaccepted quote, so negotiation can be tested in isolation. */
async function openQuote(h: Harness): Promise<{
  customer: Awaited<ReturnType<typeof signInAs>>;
  manager: Awaited<ReturnType<typeof signInAs>>;
  requestId: string;
  quoteId: string;
  printerId: string;
}> {
  const manager = await signInAs(h.app, 'manager@printy.test');
  const customer = await signInAs(h.app, 'customer@printy.test');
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
    managerId: manager.agent?.userId,
  });
  const requestId = (created.json() as { id: string }).id;
  const eligible = (
    await manager.get(`/api/manager/printers?requestId=${requestId}`).then((r) => r.json() as Array<{ printerId: string }>)
  )[0];
  if (!eligible) throw new Error('no eligible printer');
  const quote = await manager.post(`/api/manager/requests/${requestId}/quotes`, {
    printerId: eligible.printerId,
    markupCents: 250_000,
  });
  if (quote.statusCode !== 201) throw new Error(`quote failed: ${quote.body}`);
  return {
    customer,
    manager,
    requestId,
    quoteId: (quote.json() as { quoteId: string }).quoteId,
    printerId: eligible.printerId,
  };
}

describe('state machine and concurrency', () => {
  it('rejects an action the stage does not allow', async () => {
    const fixture = await paidOrder(h);
    const assignment = await approveArtworkAndOffer(h, fixture);
    await fixture.printer.post(`/api/printer/offers/${assignment.assignmentId}/respond`, { decision: 'accept' });
    const revision = fixture.revision();
    const jump = await fixture.printer.post(`/api/printer/orders/${fixture.orderId}/actions`, {
      action: 'dispatch',
      expectedRevision: revision,
    });
    expect(jump.statusCode).toBe(409);
    expect((jump.json() as { error: { code: string } }).error.code).toBe('invalid_transition');
  });

  it('rejects a stale revision instead of overwriting', async () => {
    const fixture = await paidOrder(h);
    const assignment = await approveArtworkAndOffer(h, fixture);
    await fixture.printer.post(`/api/printer/offers/${assignment.assignmentId}/respond`, { decision: 'accept' });
    const stale = await fixture.printer.post(`/api/printer/orders/${fixture.orderId}/actions`, {
      action: 'start_production',
      expectedRevision: fixture.revision() + 10,
    });
    expect(stale.statusCode).toBe(409);
    expect((stale.json() as { error: { code: string } }).error.code).toBe('stale_revision');
  });

  it('lets exactly one of two simultaneous dispatches win', async () => {
    const fixture = await paidOrder(h);
    const revision = await toQualityCheck(fixture);
    const passed = await fixture.printer.post(`/api/printer/orders/${fixture.orderId}/actions`, {
      action: 'quality_passed',
      expectedRevision: revision,
    });
    expect(passed.statusCode).toBe(200);
    const dispatchRevision = (passed.json() as { revision: number }).revision;

    const [a, b] = await Promise.all([
      fixture.printer.post(`/api/printer/orders/${fixture.orderId}/actions`, {
        action: 'dispatch',
        expectedRevision: dispatchRevision,
        idempotencyKey: 'race-a',
      }),
      fixture.printer.post(`/api/printer/orders/${fixture.orderId}/actions`, {
        action: 'dispatch',
        expectedRevision: dispatchRevision,
        idempotencyKey: 'race-b',
      }),
    ]);
    const codes = [a.statusCode, b.statusCode].sort();
    // Exactly one wins. The loser sees the order had already moved on.
    expect(codes).toEqual([200, 409]);
    const code = (a.statusCode === 200 ? a : b).json() as { handover_code: string };
    expect(code.handover_code).toBeTruthy();
  });

  it('returns the same result when the same action is retried with its idempotency key', async () => {
    const fixture = await paidOrder(h);
    const assignment = await approveArtworkAndOffer(h, fixture);
    await fixture.printer.post(`/api/printer/offers/${assignment.assignmentId}/respond`, { decision: 'accept' });
    const revision = fixture.revision();
    const first = await fixture.printer.post(`/api/printer/orders/${fixture.orderId}/actions`, {
      action: 'start_production',
      expectedRevision: revision,
      idempotencyKey: 'retry-start',
    });
    const second = await fixture.printer.post(`/api/printer/orders/${fixture.orderId}/actions`, {
      action: 'start_production',
      expectedRevision: revision,
      idempotencyKey: 'retry-start',
    });
    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(second.body).toEqual(first.body);
    expect(fixture.stage()).toBe('in_production');
  });
});

describe('quote preview', () => {
  it('reports a usable minimum markup instead of echoing the production cost', async () => {
    const open = await openQuote(h);
    const quote = await open.manager.post(`/api/manager/requests/${open.requestId}/quote-preview`, {
      printerId: open.printerId,
      markupCents: 250_000,
    });
    expect(quote.statusCode).toBe(200);
    const body = quote.json() as { productionCostCents: number; minimumMarkupCents: number; clientTotalCents: number };
    expect(body.minimumMarkupCents).toBeGreaterThan(0);
    expect(body.minimumMarkupCents).toBeLessThan(body.productionCostCents);
    expect(250_000).toBeGreaterThanOrEqual(body.minimumMarkupCents);
  });

  it('refuses a rate card priced in fractions of a shilling', async () => {
    const printer = await signInAs(h.app, 'printer@printy.test');
    const response = await printer.put('/api/printer/rate-card', {
      entries: [
        {
          productCode: 'flyers-a5',
          paperCode: 'gloss',
          gsm: 130,
          sides: 2,
          unitCostCents: 1250,
          minimumCents: 250000,
          setupCents: 80000,
          leadDays: 4,
        },
      ],
      publish: false,
    });
    expect(response.statusCode).toBe(400);
    expect((response.json() as { error: { code: string } }).error.code).toBe('rate_not_whole_shillings');
  });
});

describe('quote versioning', () => {
  it('supersedes the older version and refuses acceptance of it', async () => {
    const open = await openQuote(h);
    const first = (await open.manager.get(`/api/manager/requests/${open.requestId}`)).json() as {
      quotes: Array<{ id: string; version: number }>;
    };
    const v1 = first.quotes[0];
    if (!v1) throw new Error('no quote');
    const second = await open.manager.post(`/api/manager/requests/${open.requestId}/quotes`, {
      printerId: open.printerId,
      markupCents: 300_000,
    });
    expect(second.statusCode).toBe(201);
    expect((second.json() as { version: number }).version).toBe(v1.version + 1);

    const acceptOld = await open.customer.post(`/api/customer/quotes/${v1.id}/accept`, {
      expectedVersion: v1.version,
    });
    expect(acceptOld.statusCode).toBe(409);
    // Either code is correct here; the request must never create a second order for v1.
    expect(['version_mismatch', 'quote_superseded']).toContain(
      (acceptOld.json() as { error: { code: string } }).error.code,
    );

    const status = h.db.prepare('SELECT status FROM quotes WHERE id = ?').get(v1.id) as { status: string };
    expect(status.status).toBe('superseded');
  });

  it('refuses an expired quote', async () => {
    const open = await openQuote(h);
    h.db.prepare('UPDATE quotes SET expires_at = ? WHERE id = ?').run(new Date(Date.now() - 1000).toISOString(), open.quoteId);
    const response = await open.customer.post(`/api/customer/quotes/${open.quoteId}/accept`, { expectedVersion: 1 });
    expect(response.statusCode).toBe(409);
    expect((response.json() as { error: { code: string } }).error.code).toBe('quote_expired');
  });

  it('refuses an offer that has expired, and sweeps it to expired', async () => {
    const fixture = await paidOrder(h);
    const assignment = await approveArtworkAndOffer(h, fixture);
    h.db.prepare('UPDATE assignments SET expires_at = ? WHERE id = ?').run(new Date(Date.now() - 60_000).toISOString(), assignment.assignmentId);
    const response = await fixture.printer.post(`/api/printer/offers/${assignment.assignmentId}/respond`, { decision: 'accept' });
    expect(response.statusCode).toBe(409);

    const { runSweeps } = await import('../src/workers/sweeps.js');
    runSweeps(h.db);
    const row = h.db.prepare('SELECT status FROM assignments WHERE id = ?').get(assignment.assignmentId) as { status: string };
    expect(row.status).toBe('expired');
  });
});

describe('database invariants', () => {
  it('refuses a quote split that does not sum to the client total', async () => {
    const fixture = await paidOrder(h, { pay: false });
    expect(() =>
      h.db
        .prepare(
          'INSERT INTO quote_financials (quote_id, shop_payout_cents, manager_payout_cents, platform_fee_cents, client_total_cents, policy_version, tier) VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
        .run(fixture.quoteId, 1, 1, 1, 5, 'x', 'x'),
    ).toThrow(/must sum/i);
  });

  it('allows only one live assignment per order', async () => {
    const fixture = await paidOrder(h);
    await approveArtworkAndOffer(h, fixture);
    expect(() =>
      h.db
        .prepare(
          "INSERT INTO assignments (id, order_id, printer_id, status, payout_cents, expires_at, created_at, updated_at) VALUES (?, ?, ?, 'offered', 1, ?, ?, ?)",
        )
        .run('asg_dup', fixture.orderId, fixture.printerId, new Date().toISOString(), new Date().toISOString(), new Date().toISOString()),
    ).toThrow(/UNIQUE/i);
  });

  it('keeps accepted terms immutable', async () => {
    const fixture = await paidOrder(h, { pay: false });
    expect(() =>
      h.db.prepare("UPDATE order_terms SET snapshot_json = '{}' WHERE order_id = ?").run(fixture.orderId),
    ).toThrow(/immutable/i);
  });

  it('refuses a duplicate provider reference', async () => {
    const fixture = await paidOrder(h);
    const attempt = h.db.prepare('SELECT provider_ref FROM payment_attempts WHERE payment_id = (SELECT id FROM payments WHERE order_id = ?)').get(fixture.orderId) as {
      provider_ref: string;
    };
    expect(() =>
      h.db
        .prepare(
          'INSERT INTO payment_attempts (id, payment_id, state, provider_ref, phone, expected_amount_cents, initiated_at, expires_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          'pat_dup',
          (h.db.prepare('SELECT id FROM payments WHERE order_id = ?').get(fixture.orderId) as { id: string }).id,
          'pending',
          attempt.provider_ref,
          '254712345678',
          1,
          new Date().toISOString(),
          new Date().toISOString(),
          new Date().toISOString(),
        ),
    ).toThrow(/UNIQUE/i);
  });
});
