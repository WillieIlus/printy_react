import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api, setCsrfToken } from '../src/api.js';

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  setCsrfToken('csrf-token-value');
  fetchMock.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('api client', () => {
  it('calls same-origin paths, sends the CSRF header, and never puts a token in the body', async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } }),
    );
    await api('/customer/requests', { body: { hello: 'world' } });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/customer/requests');
    expect(url.startsWith('/api')).toBe(true);
    expect(init.credentials).toBe('same-origin');
    const headers = init.headers as Record<string, string>;
    expect(headers['x-csrf-token']).toBe('csrf-token-value');
    expect(init.body).toBe(JSON.stringify({ hello: 'world' }));
  });

  it('does not send a CSRF header on reads', async () => {
    fetchMock.mockResolvedValue(new Response('[]', { status: 200 }));
    await api('/customer/orders');
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)['x-csrf-token']).toBeUndefined();
  });

  it('surfaces field errors from the server as a typed error', async () => {
    fetchMock.mockImplementation(
      async () =>
        new Response(
          JSON.stringify({ error: { code: 'validation_failed', message: 'Check fields', fields: { quantity: 'Too many' } } }),
          { status: 400, headers: { 'content-type': 'application/json' } },
        ),
    );
    await expect(api('/customer/requests', { body: {} })).rejects.toMatchObject({
      status: 400,
      code: 'validation_failed',
      fields: { quantity: 'Too many' },
    });
    try {
      await api('/customer/requests', { body: {} });
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError);
    }
  });
});
