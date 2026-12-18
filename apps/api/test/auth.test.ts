import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, makeHarness, signInAs, type Harness } from './harness.js';

let h: Harness;
beforeAll(async () => {
  h = await makeHarness({}, { rateLimits: true });
});
afterAll(async () => {
  await h.close();
});

describe('sessions and credentials', () => {
  it('registers, verifies and signs in with an HttpOnly session cookie', async () => {
    const client = new Client(h.app);
    const registered = await client.post('/api/auth/register', {
      email: 'new.customer@example.test',
      password: 'CorrectHorseBattery',
      fullName: 'New Customer',
    });
    expect(registered.statusCode).toBe(201);
    const body = registered.json() as { id: string; dev_verification_token?: string; email_verified: boolean };
    expect(body.email_verified).toBe(false);

    // Sign-in before verification is allowed; ordering is blocked until confirmed.
    const raw = await h.app.inject({
      method: 'POST',
      url: '/api/auth/sign-in',
      payload: { email: 'new.customer@example.test', password: 'CorrectHorseBattery' },
    });
    expect(raw.statusCode).toBe(200);
    const cookie = String(raw.headers['set-cookie']);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    await client.signIn('new.customer@example.test', 'CorrectHorseBattery');

    const blocked = await client.post('/api/customer/requests', {
      spec: { productCode: 'flyers-a5', paperCode: 'gloss', gsm: 130, sides: 2, quantity: 100, finishing: [], speed: 'standard' },
      deliveryLocation: 'Nairobi',
    });
    expect(blocked.statusCode).toBe(403);
    expect((blocked.json() as { error: { code: string } }).error.code).toBe('email_unverified');

    const verified = await client.post('/api/auth/verify-email', { token: body.dev_verification_token });
    expect(verified.statusCode).toBe(200);

    const allowed = await client.post('/api/customer/requests', {
      spec: { productCode: 'flyers-a5', paperCode: 'gloss', gsm: 130, sides: 2, quantity: 100, finishing: [], speed: 'standard' },
      deliveryLocation: 'Nairobi',
    });
    expect(allowed.statusCode).toBe(201);
  });

  it('rejects duplicate registrations and weak passwords', async () => {
    const client = new Client(h.app);
    const duplicate = await client.post('/api/auth/register', {
      email: 'customer@printy.test',
      password: 'AnotherPassword1',
      fullName: 'Copy Cat',
    });
    expect(duplicate.statusCode).toBe(409);

    const weak = await client.post('/api/auth/register', {
      email: 'weak@example.test',
      password: 'short',
      fullName: 'Weak Password',
    });
    expect(weak.statusCode).toBe(400);
    expect((weak.json() as { error: { fields: Record<string, string> } }).error.fields.password).toBeTruthy();
  });

  it('gives the same answer for a wrong password and an unknown account', async () => {
    const client = new Client(h.app);
    const wrong = await client.post('/api/auth/sign-in', { email: 'customer@printy.test', password: 'not-the-password' });
    const unknown = await client.post('/api/auth/sign-in', { email: 'ghost@printy.test', password: 'not-the-password' });
    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(wrong.json()).toEqual(unknown.json());
  });

  it('requires the CSRF header on state-changing requests', async () => {
    const customer = await signInAs(h.app, 'customer@printy.test');
    const withoutCsrf = await h.app.inject({
      method: 'POST',
      url: '/api/customer/requests',
      payload: {
        spec: { productCode: 'flyers-a5', paperCode: 'gloss', gsm: 130, sides: 2, quantity: 100, finishing: [], speed: 'standard' },
        deliveryLocation: 'Nairobi',
      },
      headers: { cookie: customer.agent?.cookie ?? '' },
    });
    expect(withoutCsrf.statusCode).toBe(403);
    expect((withoutCsrf.json() as { error: { code: string } }).error.code).toBe('csrf_failed');

    const wrongToken = await h.app.inject({
      method: 'POST',
      url: '/api/customer/requests',
      payload: {
        spec: { productCode: 'flyers-a5', paperCode: 'gloss', gsm: 130, sides: 2, quantity: 100, finishing: [], speed: 'standard' },
        deliveryLocation: 'Nairobi',
      },
      headers: { cookie: customer.agent?.cookie ?? '', 'x-csrf-token': 'a'.repeat(32) },
    });
    expect(wrongToken.statusCode).toBe(403);
  });

  it('revokes the session on sign-out', async () => {
    const customer = await signInAs(h.app, 'customer@printy.test');
    const before = await customer.get('/api/auth/me');
    expect((before.json() as { user: { id: string } | null }).user).toBeTruthy();
    const out = await customer.post('/api/auth/sign-out', {});
    expect(out.statusCode).toBe(200);
    const after = await h.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: customer.agent?.cookie ?? '' } });
    expect((after.json() as { user: unknown }).user).toBeNull();
  });

  it('rate limits repeated sign-in attempts', async () => {
    const client = new Client(h.app);
    let last = 0;
    for (let i = 0; i < 14; i += 1) {
      const response = await client.post('/api/auth/sign-in', { email: 'bruteforce@example.test', password: `guess-${i}` });
      last = response.statusCode;
    }
    expect(last).toBe(429);
  });

  it('answers 404 rather than 403 for unknown routes, and reports health', async () => {
    const missing = await new Client(h.app).get('/api/nope');
    expect(missing.statusCode).toBe(404);
    const health = await new Client(h.app).get('/api/health');
    expect(health.statusCode).toBe(200);
    expect((health.json() as { status: string }).status).toBe('ok');
  });
});
