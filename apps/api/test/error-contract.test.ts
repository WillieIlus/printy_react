import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, makeHarness, multipartFile, paidOrder, pdfBytes, signInAs, type Harness, type OrderFixture } from './harness.js';

/**
 * The error envelope is part of the client contract: the browser and any future mobile client
 * branch on `error.code`, not on the wording of `error.message`. These tests pin the codes the
 * client actually relies on, so a rename cannot slip through as a cosmetic change.
 *
 * Every code here is listed in docs/11_ERROR_CATALOGUE.md.
 */
let h: Harness;
let order: OrderFixture;

const codeOf = (response: { json: () => unknown }): string =>
  ((response.json() as { error?: { code?: string } }).error?.code ?? 'missing');

beforeAll(async () => {
  h = await makeHarness();
  order = await paidOrder(h);
}, 60_000);

afterAll(async () => {
  await h.close();
});

describe('authentication codes', () => {
  it('answers invalid_credentials identically for a wrong password and an unknown account', async () => {
    const anonymous = new Client(h.app);
    const wrong = await anonymous.post('/api/auth/sign-in', { email: 'customer@printy.test', password: 'not-the-password' });
    const unknown = await anonymous.post('/api/auth/sign-in', { email: 'ghost@printy.test', password: 'not-the-password' });
    expect(wrong.statusCode).toBe(401);
    expect(codeOf(wrong)).toBe('invalid_credentials');
    // Uniform failure: the two answers must not differ in any way.
    expect(unknown.statusCode).toBe(wrong.statusCode);
    expect(unknown.json()).toEqual(wrong.json());
  });

  it('answers unauthorized when no session is presented', async () => {
    const response = await new Client(h.app).get('/api/customer/requests');
    expect(response.statusCode).toBe(401);
    expect(codeOf(response)).toBe('unauthorized');
  });

  it('answers forbidden for a signed-in caller in the wrong role', async () => {
    const response = await order.customer.get('/api/manager/orders');
    expect(response.statusCode).toBe(403);
    expect(codeOf(response)).toBe('forbidden');
  });

  it('answers csrf_failed when the token is missing', async () => {
    const response = await h.app.inject({
      method: 'POST',
      url: '/api/customer/requests',
      payload: {
        spec: { productCode: 'flyers-a5', paperCode: 'gloss', gsm: 130, sides: 2, quantity: 100, finishing: [], speed: 'standard' },
        deliveryLocation: 'Nairobi',
      },
      headers: { cookie: order.customer.agent?.cookie ?? '' },
    });
    expect(response.statusCode).toBe(403);
    expect(codeOf(response)).toBe('csrf_failed');
  });

  it('answers rate_limited once sign-in attempts pile up', async () => {
    const limited = await makeHarness({}, { rateLimits: true });
    try {
      const anonymous = new Client(limited.app);
      const attempts = [];
      for (let i = 0; i < 12; i += 1) {
        attempts.push(await anonymous.post('/api/auth/sign-in', { email: 'customer@printy.test', password: 'wrong-password' }));
      }
      const blocked = attempts.find((attempt) => attempt.statusCode === 429);
      expect(blocked, 'expected a 429 after repeated failures').toBeTruthy();
      expect(codeOf(blocked!)).toBe('rate_limited');
    } finally {
      await limited.close();
    }
  }, 30_000);
});

describe('authorisation codes', () => {
  it('answers not_found for another customer’s request, never forbidden', async () => {
    const other = await signInAs(h.app, 'manager2@printy.test');
    expect((await other.get('/api/manager/requests')).statusCode).toBe(200);
    const stranger = await new Client(h.app).get(`/api/manager/requests/${order.requestId}`);
    expect(stranger.statusCode).toBe(401);

    const foreign = await other.get(`/api/manager/requests/${order.requestId}`);
    expect(foreign.statusCode).toBe(404);
    expect(codeOf(foreign)).toBe('not_found');
  });

  it('answers not_found for an unknown route', async () => {
    const response = await new Client(h.app).get('/api/this-route-does-not-exist');
    expect(response.statusCode).toBe(404);
    expect(codeOf(response)).toBe('not_found');
  });
});

describe('input codes', () => {
  it('answers validation_failed with per-field messages', async () => {
    const response = await order.customer.post('/api/customer/requests', { spec: { quantity: -5 } });
    expect(response.statusCode).toBe(400);
    expect(codeOf(response)).toBe('validation_failed');
    const fields = (response.json() as { error: { fields: Record<string, string> } }).error.fields;
    expect(Object.keys(fields).length).toBeGreaterThan(0);
  });

  it('answers file_content_mismatch when an upload lies about its type', async () => {
    const fake = multipartFile('evil.pdf', 'application/pdf', Buffer.from('MZ\x90\x00not a pdf'));
    const response = await order.customer.postRaw(`/api/customer/artwork?orderId=${order.orderId}`, fake.body, {
      'content-type': fake.contentType,
    });
    expect(response.statusCode).toBe(415);
    expect(codeOf(response)).toBe('file_content_mismatch');
  });

  it('answers request_rejected for a body that is not multipart', async () => {
    const response = await order.customer.postRaw(`/api/customer/artwork?orderId=${order.orderId}`, Buffer.from('%PDF-1.4'), {
      'content-type': 'text/plain',
    });
    expect([406, 415]).toContain(response.statusCode);
    expect(codeOf(response)).toBe('request_rejected');
  });
});

describe('business-rule codes', () => {
  it('answers markup_below_floor rather than quietly accepting a thin margin', async () => {
    const managerId = order.manager.agent?.userId as string;
    const created = await order.customer.post('/api/customer/requests', {
      spec: order.spec,
      deliveryLocation: 'Kilimani, Nairobi',
      managerId,
    });
    expect(created.statusCode).toBe(201);
    const requestId = (created.json() as { id: string }).id;

    const eligible = (await order.manager
      .get(`/api/manager/printers?requestId=${requestId}`)
      .then((response) => response.json() as Array<{ printerId: string }>))[0];
    expect(eligible).toBeTruthy();

    const belowFloor = await order.manager.post(`/api/manager/requests/${requestId}/quotes`, {
      printerId: eligible!.printerId,
      markupCents: 1,
    });
    expect(belowFloor.statusCode).toBe(400);
    expect(codeOf(belowFloor)).toBe('markup_below_floor');
  });

  it('answers handover_code_incorrect for a wrong delivery code', async () => {
    const fresh = await paidOrder(h);
    const upload = multipartFile('art.pdf', 'application/pdf', pdfBytes('contract'));
    const uploaded = await fresh.customer.postRaw(`/api/customer/artwork?orderId=${fresh.orderId}`, upload.body, {
      'content-type': upload.contentType,
    });
    expect(uploaded.statusCode).toBe(201);
    const fileId = (uploaded.json() as { id: string }).id;

    const reviewed = await fresh.manager.post(`/api/manager/artwork/${fileId}/review`, { decision: 'approve' });
    expect(reviewed.statusCode).toBe(200);

    const offer = await fresh.manager.post(`/api/manager/orders/${fresh.orderId}/offers`, {
      printerId: fresh.printer.agent?.userId,
    });
    expect(offer.statusCode).toBe(201);
    const assignmentId = (offer.json() as { assignmentId: string }).assignmentId;

    const accepted = await fresh.printer.post(`/api/printer/offers/${assignmentId}/respond`, { decision: 'accept' });
    expect(accepted.statusCode).toBe(200);
    let revision = (accepted.json() as { revision: number }).revision;

    for (const action of ['start_production', 'finish_printing', 'finish_finishing', 'quality_passed', 'dispatch']) {
      const step = await fresh.printer.post(`/api/printer/orders/${fresh.orderId}/actions`, {
        action,
        expectedRevision: revision,
        idempotencyKey: `contract-${action}-${revision}`,
      });
      expect(step.statusCode, `${action}: ${step.body}`).toBe(200);
      revision = (step.json() as { revision: number }).revision;
    }

    const wrong = await fresh.customer.post(`/api/customer/orders/${fresh.orderId}/actions`, {
      action: 'confirm_receipt',
      expectedRevision: revision,
      handoverCode: 'ZZZZZZ',
    });
    // 409, not 400: the code is well-formed but conflicts with this order's state, and the
    // message carries the remaining attempts.
    expect(wrong.statusCode).toBe(409);
    expect(codeOf(wrong)).toBe('handover_code_incorrect');
  }, 30_000);
});
