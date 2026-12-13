/**
 * Read benchmark: the public quote page, which is the legacy hot read (`/api/q/<token>/`).
 * Compares like-for-like: same in-process transport, same warm database.
 */
import { performance } from 'node:perf_hooks';
import { instrument } from '../src/db/index.js';
import { makeHarness, signInAll } from '../test/harness.js';

const REQUESTS = Number(process.env.BENCH_READS ?? 300);

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)] ?? 0;
}

async function main(): Promise<void> {
  const h = await makeHarness();
  const { customer, manager } = await signInAll(h);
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
  const quote = await manager.post(`/api/manager/requests/${requestId}/quotes`, {
    printerId: eligible?.printerId,
    markupCents: 250_000,
  });
  const token = (quote.json() as { public_token: string }).public_token;
  const order = h.db.prepare('SELECT reference FROM orders').get() as { reference: string } | undefined;

  const counter = instrument(h.db);
  const times: number[] = [];
  const statements: number[] = [];
  let payloadBytes = 0;

  for (let i = 0; i < REQUESTS; i += 1) {
    counter.reset();
    const started = performance.now();
    const response = await h.app.inject({ method: 'GET', url: `/api/public/quotes/${token}` });
    times.push(performance.now() - started);
    statements.push(counter.count());
    payloadBytes = response.rawPayload.byteLength;
    if (response.statusCode !== 200) throw new Error(response.body);
  }

  // Same measurement for reference tracking, so a second hot read is not a surprise.
  const trackStats = { times: [] as number[], statements: [] as number[] };
  if (order) {
    for (let i = 0; i < Math.min(REQUESTS, 200); i += 1) {
      counter.reset();
      const started = performance.now();
      await h.app.inject({ method: 'GET', url: `/api/public/track/${order.reference}` });
      trackStats.times.push(performance.now() - started);
      trackStats.statements.push(counter.count());
    }
  }

  const summary = {
    workload: `public quote read, ${REQUESTS} sequential requests`,
    environment: {
      node: process.version,
      platform: `${process.platform}/${process.arch}`,
      storage: 'SQLite (node:sqlite) on local disk, WAL',
      transport: 'Fastify app.inject (in-process, no socket)',
      warm: true,
    },
    quote_read: {
      p50_ms: Number(percentile(times, 50).toFixed(2)),
      p95_ms: Number(percentile(times, 95).toFixed(2)),
      p99_ms: Number(percentile(times, 99).toFixed(2)),
      statements_per_request: percentile(statements, 50),
      max_statements: Math.max(...statements),
      payload_bytes: payloadBytes,
    },
    track_read: order
      ? {
          p50_ms: Number(percentile(trackStats.times, 50).toFixed(2)),
          p95_ms: Number(percentile(trackStats.times, 95).toFixed(2)),
          statements_per_request: percentile(trackStats.statements, 50),
        }
      : null,
  };
  // eslint-disable-next-line no-console
  console.log(JSON.stringify(summary, null, 2));
  await h.close();
}

main().catch((error) => {
  // eslint-disable-next-line no-console
  console.error(error);
  process.exit(1);
});
