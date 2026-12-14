import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  Client,
  approveArtworkAndOffer,
  makeHarness,
  multipartFile,
  paidOrder,
  pdfBytes,
  signInAs,
  type Harness,
  type OrderFixture,
} from './harness.js';

/**
 * Object-level authorisation. Every one of these is a browser request a determined user
 * could actually make, and every one must fail server-side. Hiding a button is not a test.
 */
let h: Harness;
let fixture: OrderFixture;
let outsider: Client;
let managerTwo: Client;

beforeAll(async () => {
  h = await makeHarness();
  fixture = await paidOrder(h);
  await approveArtworkAndOffer(h, fixture);

  outsider = new Client(h.app);
  const registered = await outsider.post('/api/auth/register', {
    email: 'outsider@example.test',
    password: 'OutsiderPassword1',
    fullName: 'Out Sider',
  });
  const token = (registered.json() as { dev_verification_token?: string }).dev_verification_token;
  await outsider.post('/api/auth/verify-email', { token });
  await outsider.signIn('outsider@example.test', 'OutsiderPassword1');

  managerTwo = await signInAs(h.app, 'manager2@printy.test');
}, 60_000);

afterAll(async () => {
  await h.close();
});

describe('cross-tenant read denial', () => {
  it('hides another customer’s order behind a 404, not a 403', async () => {
    const response = await outsider.get(`/api/customer/orders/${fixture.orderId}`);
    expect(response.statusCode).toBe(404);
  });

  it('hides the request and quote from another customer', async () => {
    expect((await outsider.get(`/api/customer/requests/${fixture.requestId}`)).statusCode).toBe(404);
    expect((await outsider.get(`/api/customer/quotes/${fixture.quoteId}`)).statusCode).toBe(404);
  });

  it('hides the order from a manager who does not own it', async () => {
    expect((await managerTwo.get(`/api/manager/orders/${fixture.orderId}`)).statusCode).toBe(404);
    expect((await managerTwo.get(`/api/manager/requests/${fixture.requestId}`)).statusCode).toBe(404);
  });

  it('refuses a customer’s attempt to accept a quote they do not own', async () => {
    const response = await outsider.post(`/api/customer/quotes/${fixture.quoteId}/accept`, { expectedVersion: 1 });
    expect(response.statusCode).toBe(404);
  });

  it('refuses a manager acting on someone else’s request', async () => {
    const response = await managerTwo.post(`/api/manager/requests/${fixture.requestId}/quotes`, {
      printerId: fixture.printerId,
      markupCents: 300_000,
    });
    expect([403, 404]).toContain(response.statusCode);
  });
});

describe('role boundaries', () => {
  it('blocks customers from manager and ops surfaces', async () => {
    expect((await fixture.customer.get('/api/manager/orders')).statusCode).toBe(403);
    expect((await fixture.customer.get('/api/ops/dashboard')).statusCode).toBe(403);
    expect((await fixture.customer.get('/api/ops/audit')).statusCode).toBe(403);
    expect((await fixture.printer.get('/api/ops/payments')).statusCode).toBe(403);
    expect((await fixture.manager.post(`/api/printer/offers/x/respond`, { decision: 'accept' })).statusCode).toBe(403);
  });

  it('requires a signed-in user for private files', async () => {
    const file = h.db
      .prepare('SELECT id FROM artwork_files WHERE order_id = ? LIMIT 1')
      .get(fixture.orderId) as { id: string };
    const anonymous = await new Client(h.app).get(`/api/files/${file.id}/download`);
    expect(anonymous.statusCode).toBe(401);
    expect((await outsider.get(`/api/files/${file.id}/download`)).statusCode).toBe(404);
  });

  it('does not expose any shop or customer identity to the other side', async () => {
    const printerView = (await fixture.printer.get(`/api/printer/assignments/${fixture.orderId}`)).body;
    expect(printerView).not.toContain('Muthoni');
    expect(printerView).not.toContain('customer_phone');
    expect(printerView).not.toContain('0712');

    const managerInbox = (await fixture.manager.get('/api/manager/requests')).body;
    expect(managerInbox).not.toContain('Riverside Press');
  });

  it('keeps unverified printers out of live work', async () => {
    const pending = await signInAs(h.app, 'printer2@printy.test');
    const assignments = await pending.get('/api/printer/assignments');
    expect(assignments.statusCode).toBe(200);
    expect((assignments.json() as unknown[]).length).toBe(0);
    const live = await pending.post('/api/printer/go-live', {});
    expect(live.statusCode).toBe(409);
    const offerToPending = await fixture.manager.post(`/api/manager/orders/${fixture.orderId}/offers`, {
      printerId: pending.agent?.userId,
    });
    expect(offerToPending.statusCode).toBe(409);
  });
});

describe('session cookie policy', () => {
  it('defaults to a Lax, host-only cookie', async () => {
    const anonymous = new Client(h.app);
    const response = await anonymous.post('/api/auth/sign-in', {
      email: 'customer@printy.test',
      password: 'PrintyDemo2024!',
    });
    expect(response.statusCode).toBe(200);
    const cookie = String(response.headers['set-cookie']);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).not.toContain('Secure');
  });

  it('can be widened for an app embedded in a third-party frame', async () => {
    // A `Lax` cookie is not sent inside a cross-site frame, so an embedded deployment needs
    // `None`, which browsers only accept together with `Secure`.
    const framed = await makeHarness({ cookieSameSite: 'none' });
    try {
      const anonymous = new Client(framed.app);
      const response = await anonymous.post('/api/auth/sign-in', {
        email: 'customer@printy.test',
        password: 'PrintyDemo2024!',
      });
      const cookie = String(response.headers['set-cookie']);
      expect(cookie).toContain('SameSite=None');
      expect(cookie).toContain('Secure');
    } finally {
      await framed.close();
    }
  }, 30_000);
});

describe('service surface', () => {
  it('answers the root with a descriptor, so a preview pointed at the API is not a 404', async () => {
    const anonymous = new Client(h.app);
    const response = await anonymous.get('/');
    expect(response.statusCode).toBe(200);
    const body = response.json() as { service: string; status: string; health: string };
    expect(body.service).toBe('printy-api');
    expect(body.status).toBe('ok');
    expect(body.health).toBe('/api/health');
  });

  it('still 404s an unexpected path', async () => {
    const anonymous = new Client(h.app);
    const response = await anonymous.get('/api/nope');
    expect(response.statusCode).toBe(404);
    expect((response.json() as { error: { code: string } }).error.code).toBe('not_found');
  });
});

describe('request handling', () => {
  it('answers an unsupported content type with 415, not a server error', async () => {
    const response = await fixture.customer.postRaw(`/api/customer/artwork?orderId=${fixture.orderId}`, Buffer.from('%PDF-1.4'), {
      'content-type': 'text/plain',
    });
    // Fastify/multipart reports 406 for a non-multipart upload; either way it is a client
    // error, never a 500.
    expect([406, 415]).toContain(response.statusCode);
    expect((response.json() as { error: { code: string } }).error.code).toBe('request_rejected');
  });
});

describe('public surface', () => {
  it('rejects a tampered quote token', async () => {
    const requests = await fixture.customer.get(`/api/customer/requests/${fixture.requestId}`);
    const token = (requests.json() as { quotes: Array<{ public_token: string }> }).quotes[0]?.public_token;
    if (!token) throw new Error('missing token');
    const flipped = `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`;
    expect((await new Client(h.app).get(`/api/public/quotes/${flipped}`)).statusCode).toBe(404);
  });

  it('shows only the stage for public tracking', async () => {
    const order = h.db.prepare('SELECT reference FROM orders WHERE id = ?').get(fixture.orderId) as { reference: string };
    const tracked = await new Client(h.app).get(`/api/public/track/${order.reference}`);
    expect(tracked.statusCode).toBe(200);
    expect(tracked.body).not.toContain('total_cents');
    expect(tracked.body).not.toContain('Muthoni');
  });

  it('never exposes the shop to the printer’s customer-side view', async () => {
    const upload = multipartFile('more.pdf', 'application/pdf', pdfBytes('more'));
    await fixture.customer.postRaw(`/api/customer/artwork?orderId=${fixture.orderId}`, upload.body, {
      'content-type': upload.contentType,
    });
    const customerView = (await fixture.customer.get(`/api/customer/orders/${fixture.orderId}`)).body;
    expect(customerView).not.toContain('Riverside');
    expect(customerView).not.toContain('shop_name');
  });
});
