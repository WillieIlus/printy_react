import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp, simulatorProvider } from '../src/app.js';
import { loadConfig, type Config } from '../src/env.js';
import { openDb, type Db } from '../src/db/index.js';
import { RateLimiter } from '../src/auth/rate-limit.js';
import { seed } from '../src/seed.js';

export interface Harness {
  app: FastifyInstance;
  db: Db;
  config: Config;
  close: () => Promise<void>;
}

export async function makeHarness(
  overrides: Partial<Config> = {},
  options: { rateLimits?: boolean } = {},
): Promise<Harness> {
  const dir = mkdtempSync(path.join(tmpdir(), 'printy-test-'));
  const config = loadConfig({
    env: 'test',
    isProduction: false,
    dataDir: dir,
    dbPath: path.join(dir, 'test.db'),
    mediaDir: path.join(dir, 'media'),
    paymentsMode: 'simulator',
    workerMode: 'off',
    // Never reuse the development secrets in tests, and never call out to a provider.
    simulatorSecret: 'test-simulator-secret',
    callbackSecret: 'test-callback-secret',
    ...overrides,
  });
  const db = openDb({ dbPath: config.dbPath });
  seed(db);
  const app = await buildApp({
    db,
    config,
    provider: simulatorProvider(config),
    limiter: new RateLimiter(undefined, options.rateLimits ?? false),
  });
  await app.ready();
  return {
    app,
    db,
    config,
    close: async () => {
      await app.close();
      db.close();
    },
  };
}

interface Agent {
  cookie: string;
  csrf: string;
  userId: string;
  role: string;
}

export class Client {
  constructor(
    private readonly app: FastifyInstance,
    public agent: Agent | null = null,
  ) {}

  headers(extra: Record<string, string> = {}): Record<string, string> {
    const headers: Record<string, string> = { ...extra };
    if (this.agent) {
      headers.cookie = this.agent.cookie;
      headers['x-csrf-token'] = this.agent.csrf;
    }
    return headers;
  }

  async signIn(email: string, password = 'PrintyDemo2024!'): Promise<Agent> {
    const response = await this.app.inject({
      method: 'POST',
      url: '/api/auth/sign-in',
      payload: { email, password },
    });
    if (response.statusCode !== 200) throw new Error(`sign-in failed ${response.statusCode}: ${response.body}`);
    const body = response.json() as { user: { id: string; role: string }; csrf_token: string };
    const rawCookie = response.headers['set-cookie'];
    const cookieHeader = Array.isArray(rawCookie) ? rawCookie[0] : rawCookie;
    if (!cookieHeader) throw new Error('no session cookie');
    const cookie = cookieHeader.split(';')[0] ?? '';
    this.agent = { cookie, csrf: body.csrf_token, userId: body.user.id, role: body.user.role };
    return this.agent;
  }

  get(url: string) {
    return this.app.inject({ method: 'GET', url, headers: this.headers() });
  }

  post(url: string, payload?: unknown, extra: Record<string, string> = {}) {
    return this.app.inject({ method: 'POST', url, payload: payload as never, headers: this.headers(extra) });
  }

  put(url: string, payload?: unknown) {
    return this.app.inject({ method: 'PUT', url, payload: payload as never, headers: this.headers() });
  }

  postRaw(url: string, payload: Buffer, extra: Record<string, string>) {
    return this.app.inject({ method: 'POST', url, payload, headers: this.headers(extra) });
  }
}

export function multipartFile(filename: string, mime: string, contents: Buffer): { body: Buffer; contentType: string } {
  const boundary = '----printy-test-boundary';
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n`,
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return { body: Buffer.concat([head, contents, tail]), contentType: `multipart/form-data; boundary=${boundary}` };
}

export function pdfBytes(marker = 'demo artwork'): Buffer {
  return Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n% ${marker}\n%%EOF\n`, 'utf8');
}

export function signInAs(app: FastifyInstance, email: string, password?: string): Promise<Client> {
  const client = new Client(app);
  return client.signIn(email, password).then(() => client);
}

export interface OrderFixture {
  customer: Client;
  manager: Client;
  printer: Client;
  ops: Client;
  requestId: string;
  quoteId: string;
  orderId: string;
  totalCents: number;
  printerId: string;
  spec: Record<string, unknown>;
  stage: () => string;
  revision: () => number;
}

export const STANDARD_SPEC = {
  productCode: 'flyers-a5',
  paperCode: 'gloss',
  gsm: 130,
  sides: 2,
  quantity: 1000,
  finishing: ['cutting'],
  speed: 'standard',
} as const;

export async function signInAll(h: Harness): Promise<{
  customer: Client;
  manager: Client;
  printer: Client;
  ops: Client;
}> {
  return {
    customer: await signInAs(h.app, 'customer@printy.test'),
    manager: await signInAs(h.app, 'manager@printy.test'),
    printer: await signInAs(h.app, 'printer@printy.test'),
    ops: await signInAs(h.app, 'ops@printy.test'),
  };
}

/** Runs request → quote → accept → verified payment and returns the handles. */
export async function paidOrder(h: Harness, options: { pay?: boolean } = {}): Promise<OrderFixture> {
  const { customer, manager, printer, ops } = await signInAll(h);
  const managerId = manager.agent?.userId as string;
  const requestResponse = await customer.post('/api/customer/requests', {
    spec: STANDARD_SPEC,
    deliveryLocation: 'Kilimani, Nairobi',
    managerId,
  });
  if (requestResponse.statusCode !== 201) throw new Error(`request failed: ${requestResponse.body}`);
  const requestId = (requestResponse.json() as { id: string }).id;

  const eligible = (
    await manager.get(`/api/manager/printers?requestId=${requestId}`).then((r) => r.json() as Array<{ printerId: string }>)
  )[0];
  if (!eligible) throw new Error('no eligible printer');

  const quoteResponse = await manager.post(`/api/manager/requests/${requestId}/quotes`, {
    printerId: eligible.printerId,
    markupCents: 250_000,
  });
  if (quoteResponse.statusCode !== 201) throw new Error(`quote failed: ${quoteResponse.body}`);
  const quote = quoteResponse.json() as { quoteId: string; version: number; clientTotalCents: number };

  const accepted = await customer.post(`/api/customer/quotes/${quote.quoteId}/accept`, {
    expectedVersion: quote.version,
  });
  if (accepted.statusCode !== 200) throw new Error(`accept failed: ${accepted.body}`);
  const order = accepted.json() as { orderId: string; totalCents: number };

  const stage = () =>
    (
      h.db.prepare('SELECT stage FROM orders WHERE id = ?').get(order.orderId) as {
        stage: string;
      }
    ).stage;
  const revision = () =>
    (
      h.db.prepare('SELECT revision FROM orders WHERE id = ?').get(order.orderId) as {
        revision: number;
      }
    ).revision;

  if (options.pay !== false) {
    const started = await customer.post(`/api/customer/orders/${order.orderId}/payment/start`, { phone: '0712345678' });
    if (started.statusCode !== 201) throw new Error(`payment start failed: ${started.body}`);
    const attempt = started.json() as { attemptId: string };
    const paid = await customer.post(`/api/dev/payments/${attempt.attemptId}/simulate`, { outcome: 'success' });
    if (paid.statusCode !== 200) throw new Error(`payment simulate failed: ${paid.body}`);
  }

  return {
    customer,
    manager,
    printer,
    ops,
    requestId,
    quoteId: quote.quoteId,
    orderId: order.orderId,
    totalCents: order.totalCents,
    printerId: eligible.printerId,
    spec: STANDARD_SPEC,
    stage,
    revision,
  };
}

/** Uploads and approves artwork, then offers the job to the printer. */
export async function approveArtworkAndOffer(h: Harness, fixture: OrderFixture): Promise<{ assignmentId: string }> {
  const upload = multipartFile('menu.pdf', 'application/pdf', pdfBytes());
  const uploaded = await fixture.customer.postRaw(`/api/customer/artwork?orderId=${fixture.orderId}`, upload.body, {
    'content-type': upload.contentType,
  });
  if (uploaded.statusCode !== 201) throw new Error(`upload failed: ${uploaded.body}`);
  const file = uploaded.json() as { id: string };
  const review = await fixture.manager.post(`/api/manager/artwork/${file.id}/review`, { decision: 'approve' });
  if (review.statusCode !== 200) throw new Error(`review failed: ${review.body}`);
  const offer = await fixture.manager.post(`/api/manager/orders/${fixture.orderId}/offers`, {
    printerId: fixture.printerId,
  });
  if (offer.statusCode !== 201) throw new Error(`offer failed: ${offer.body}`);
  return { assignmentId: (offer.json() as { assignmentId: string }).assignmentId };
}
