/**
 * Per-step statement profiler.
 *
 * Runs one complete journey over HTTP and prints the SQL statement count for each call, so a
 * regression can be attributed to a screen or a command instead of an average. Numbers are
 * quoted in docs/07 §6.3.
 */
import { instrument } from '../src/db/index.js';
import { makeHarness, multipartFile, pdfBytes, signInAll } from '../test/harness.js';

const h = await makeHarness();
const counter = instrument(h.db);
let failures = 0;

async function step<T extends { statusCode: number }>(label: string, fn: () => Promise<T>): Promise<T> {
  counter.reset();
  const response = await fn();
  if (response.statusCode >= 400) failures += 1;
  console.log(`${label.padEnd(28)} ${String(counter.count()).padStart(3)} statements  ${response.statusCode}`);
  return response;
}

const { customer, manager, printer } = await signInAll(h);

const created = await step('create request', () =>
  customer.post('/api/customer/requests', {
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
  }),
);
const requestId = (created.json() as { id: string }).id;

const printers = await step('eligible printers', () => manager.get(`/api/manager/printers?requestId=${requestId}`));
const printerId = (printers.json() as Array<{ printerId: string }>)[0]?.printerId as string;

const quote = await step('send quote', () =>
  manager.post(`/api/manager/requests/${requestId}/quotes`, { printerId, markupCents: 250_000 }),
);
const quoteBody = quote.json() as { quoteId: string; version: number };

const accepted = await step('accept quote', () =>
  customer.post(`/api/customer/quotes/${quoteBody.quoteId}/accept`, { expectedVersion: quoteBody.version }),
);
const orderId = (accepted.json() as { orderId: string }).orderId;

const started = await step('start payment', () =>
  customer.post(`/api/customer/orders/${orderId}/payment/start`, { phone: '0712345678' }),
);
await step('simulate callback', () =>
  customer.post(`/api/dev/payments/${(started.json() as { attemptId: string }).attemptId}/simulate`, { outcome: 'success' }),
);

const upload = multipartFile('artwork.pdf', 'application/pdf', pdfBytes());
const file = await step('upload artwork', () =>
  customer.postRaw(`/api/customer/artwork?orderId=${orderId}`, upload.body, { 'content-type': upload.contentType }),
);
await step('approve artwork', () => manager.post(`/api/manager/artwork/${(file.json() as { id: string }).id}/review`, { decision: 'approve' }));

const offer = await step('offer to printer', () => manager.post(`/api/manager/orders/${orderId}/offers`, { printerId }));
let revision = (
  (await step('printer accepts offer', () =>
    printer.post(`/api/printer/offers/${(offer.json() as { assignmentId: string }).assignmentId}/respond`, { decision: 'accept' }),
  )).json() as { revision: number }
).revision;

let handover = '';
for (const action of ['start_production', 'finish_printing', 'finish_finishing', 'quality_passed', 'dispatch']) {
  const result = await step(action, () =>
    printer.post(`/api/printer/orders/${orderId}/actions`, {
      action,
      expectedRevision: revision,
      idempotencyKey: `steps-${orderId}-${action}`,
    }),
  );
  revision = (result.json() as { revision: number }).revision;
  handover = (result.json() as { handover_code?: string }).handover_code ?? handover;
}

await step('confirm receipt', () =>
  customer.post(`/api/customer/orders/${orderId}/actions`, {
    action: 'confirm_receipt',
    expectedRevision: revision,
    handoverCode: handover,
  }),
);
await step('customer order read', () => customer.get(`/api/customer/orders/${orderId}`));

await h.close();
if (failures > 0) {
  console.error(`${failures} step(s) failed`);
  process.exit(1);
}
