import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, makeHarness, type Harness } from './harness.js';

/**
 * Single-origin mode (`SERVE_WEB=1`): the API also serves the built client, so one host holds
 * both. The client-side routes must return the shell, the hashed assets must be served, and
 * anything under /api must still answer JSON rather than a page.
 */
let h: Harness;
let dir: string;

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'printy-web-'));
  mkdirSync(path.join(dir, 'assets'), { recursive: true });
  writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>printy shell</title><div id="root"></div>');
  writeFileSync(path.join(dir, 'assets', 'app.js'), 'console.log("printy")');
  h = await makeHarness({ serveWeb: true, webDist: dir });
}, 60_000);

afterAll(async () => {
  await h.close();
});

describe('framing policy', () => {
  it('allows listed ancestors to frame the document', async () => {
    const dist = mkdtempSync(path.join(tmpdir(), 'printy-web-'));
    writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>printy shell</title>');
    const framed = await makeHarness({ serveWeb: true, webDist: dist, frameAncestors: ['https://preview.example.test'] });
    try {
      const client = new Client(framed.app);
      const document = await client.get('/');
      expect(document.headers['content-security-policy']).toBe('frame-ancestors https://preview.example.test');
      // Non-document responses stay unframeable whatever the deployment allows.
      const json = await client.get('/api/health');
      expect(json.headers['x-frame-options']).toBe('DENY');
    } finally {
      await framed.close();
    }
  }, 30_000);
});

describe('single-origin web serving', () => {
  it('serves the app shell at the root', async () => {
    const client = new Client(h.app);
    const response = await client.get('/');
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/html');
    expect(response.payload).toContain('printy shell');
  });

  it('serves the shell for a client-side route instead of JSON', async () => {
    const client = new Client(h.app);
    const response = await client.get('/app/manager');
    expect(response.statusCode).toBe(200);
    expect(response.payload).toContain('printy shell');
  });

  it('serves hashed assets', async () => {
    const client = new Client(h.app);
    const response = await client.get('/assets/app.js');
    expect(response.statusCode).toBe(200);
    expect(response.payload).toContain('printy');
  });

  it('refuses framing by default, with CSP on the document and XFO on JSON', async () => {
    const client = new Client(h.app);
    const document = await client.get('/');
    expect(document.headers['content-security-policy']).toBe("frame-ancestors 'none'");
    expect(document.headers['x-frame-options']).toBeUndefined();

    const json = await client.get('/api/health');
    expect(json.headers['x-frame-options']).toBe('DENY');
    expect(json.headers['content-security-policy']).toBeUndefined();
  });

  it('keeps /api a JSON surface', async () => {
    const client = new Client(h.app);
    const health = await client.get('/api/health');
    expect(health.statusCode).toBe(200);
    expect((health.json() as { status: string }).status).toBe('ok');

    const missing = await client.get('/api/nope');
    expect(missing.statusCode).toBe(404);
    expect((missing.json() as { error: { code: string } }).error.code).toBe('not_found');
  });
});
