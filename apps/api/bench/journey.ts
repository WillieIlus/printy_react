/**
 * Journey benchmark: the same end-to-end path as the legacy measurement (request → quote →
 * accept → pay → artwork → printer → dispatch → receipt), driven in-process over HTTP so the
 * comparison is like-for-like with the Django APIClient benchmark in docs/07.
 *
 * Records wall-clock ms and SQL statements per complete journey.
 */
import { performance } from 'node:perf_hooks';
import { instrument } from '../src/db/index.js';
import { multipartFile, pdfBytes, signInAll, type Client, type Harness } from '../test/harness.js';
import { makeHarness } from '../test/harness.js';

const ITERATIONS = Number(process.env.BENCH_ITERATIONS ?? 12);

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)] ?? 0;
}

async function oneJourney(
  h: Harness,
  clients: { customer: Client; manager: Client; printer: Client },
  counter: { reset: () => void; count: () => number },
): Promise<{ ms: number; statements: number }> {
  const { customer, manager, printer } = clients;
  counter.reset();
  const started = performance.now();
  const requestResponse = await customer.post('/api/customer/requests', {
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
  const requestId = (requestResponse.json() as { id: string }).id;
  const eligible = (
    await manager.get(`/api/manager/printers?requestId=${requestId}`).then((r) => r.json() as Array<{ printerId: string }>)
  )[0];
  if (!eligible) throw new Error('no printer');
  const quote = await manager.post(`/api/manager/requests/${requestId}/quotes`, {
    printerId: eligible.printerId,
    markupCents: 250_000,
  });
  const quoteBody = quote.json() as { quoteId: string; version: number };
  const accepted = await customer.post(`/api/customer/quotes/${quoteBody.quoteId}/accept`, {
    expectedVersion: quoteBody.version,
  });
  const orderId = (accepted.json() as { orderId: string }).orderId;
  const attempt = (
    await customer.post(`/api/customer/orders/${orderId}/payment/start`, { phone: '0712345678' })
  ).json() as { attemptId: string };
  await customer.post(`/api/dev/payments/${attempt.attemptId}/simulate`, { outcome: 'success' });

  const upload = multipartFile('bench.pdf', 'application/pdf', pdfBytes('bench'));
  const file = (await customer.postRaw(`/api/customer/artwork?orderId=${orderId}`, upload.body, {
    'content-type': upload.contentType,
  })).json() as { id: string };
  await manager.post(`/api/manager/artwork/${file.id}/review`, { decision: 'approve' });

  const assignment = (await manager.post(`/api/manager/orders/${orderId}/offers`, { printerId: eligible.printerId }))
    .json() as { assignmentId: string };
  let revision = (
    (await printer.post(`/api/printer/offers/${assignment.assignmentId}/respond`, { decision: 'accept' })).json() as {
      revision: number;
    }
  ).revision;
  let handover = '';
  for (const action of ['start_production', 'finish_printing', 'finish_finishing', 'quality_passed', 'dispatch']) {
    const step = await printer.post(`/api/printer/orders/${orderId}/actions`, {
      action,
      expectedRevision: revision,
      idempotencyKey: `bench-${orderId}-${action}-${revision}`,
    });
    if (step.statusCode !== 200) throw new Error(`${action}: ${step.body}`);
    const body = step.json() as { revision: number; handover_code?: string };
    revision = body.revision;
    if (body.handover_code) handover = body.handover_code;
  }
  const received = await customer.post(`/api/customer/orders/${orderId}/actions`, {
    action: 'confirm_receipt',
    expectedRevision: revision,
    handoverCode: handover,
  });
  if (received.statusCode !== 200) throw new Error(`receipt: ${received.body}`);
  return { ms: performance.now() - started, statements: counter.count() };
}

async function main(): Promise<void> {
  const h = await makeHarness();
  // Warm-up: the first iteration pays for JIT and prepared-statement caches.
  // Sessions are established once, mirroring the legacy benchmark's force_authenticate:
  // password hashing (scrypt) is a real cost but not part of a quote-to-delivery journey.
  const clients = await signInAll(h);
  const counter = instrument(h.db);
  await oneJourney(h, clients, counter);
  const runs: Array<{ ms: number; statements: number }> = [];
  for (let i = 0; i < ITERATIONS; i += 1) runs.push(await oneJourney(h, clients, counter));

  // Sign-in cost measured separately so it is reported rather than hidden.
  const signInTimes: number[] = [];
  for (let i = 0; i < 6; i += 1) {
    const started = performance.now();
    await signInAll(h);
    signInTimes.push(performance.now() - started);
  }

  const times = runs.map((run) => run.ms);
  const statements = runs.map((run) => run.statements);
  const summary = {
    workload: 'full journey: request → quote → accept → verified payment → artwork approval → assignment → production → QA → dispatch → receipt',
    iterations: ITERATIONS,
    environment: {
      node: process.version,
      platform: `${process.platform}/${process.arch}`,
      storage: 'SQLite (node:sqlite) on local disk, WAL',
      transport: 'Fastify app.inject (in-process, no socket)',
      warm: true,
    },
    ms: {
      min: Math.min(...times).toFixed(1),
      p50: percentile(times, 50).toFixed(1),
      p95: percentile(times, 95).toFixed(1),
      max: Math.max(...times).toFixed(1),
    },
    sql_statements: { p50: percentile(statements, 50), max: Math.max(...statements) },
    sign_in_3_sessions_ms_p50: percentile(signInTimes, 50).toFixed(1),
    per_iteration: runs.map((run) => ({ ms: Number(run.ms.toFixed(1)), statements: run.statements })),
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
