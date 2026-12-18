/**
 * Render smoke test for the web client.
 *
 * Mounts each page component in jsdom and lets it talk to a running API over real HTTP,
 * so a page that would blank out in the browser (bad field access, crash in a formatter,
 * unhandled empty state) fails here instead. This is not a browser test: it proves the
 * pages render with live data, not that the layout looks right.
 *
 * It signs in as each demo role, prices the seeded request, accepts the quote and walks
 * the pages, so it changes demo data: run `yarn seed` again afterwards.
 *
 *   yarn dev            # in another terminal, with seeded demo data
 *   yarn smoke:ui
 */
import { JSDOM } from 'jsdom';

const API = process.env.API_URL ?? 'http://127.0.0.1:4000';
// Keep the real implementation: the client's global fetch is redirected to it below.
const nativeFetch: typeof fetch = globalThis.fetch;

interface Case {
  role: 'customer' | 'manager' | 'printer' | 'ops' | 'public';
  path: string;
  pattern: string;
  expect: RegExp;
}

const failures: string[] = [];
const consoleErrors: string[] = [];

function installDom(): void {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://localhost:5173/',
    pretendToBeVisual: true,
  });
  const globals: Record<string, unknown> = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
    Node: dom.window.Node,
    Event: dom.window.Event,
    CustomEvent: dom.window.CustomEvent,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    localStorage: dom.window.localStorage,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { value, writable: true, configurable: true });
  }
}

const jar = new Map<string, string>();
const cookieHeader = (): string => [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');

function absorbCookies(response: Response): void {
  const raw = response.headers.get('set-cookie');
  if (!raw) return;
  for (const part of raw.split(/,(?=[^;]+=)/)) mergeCookie(part);
}

function mergeCookie(part: string): void {
  const pair = part.split(';')[0]?.trim();
  if (!pair?.includes('=')) return;
  const [name, ...rest] = pair.split('=');
  jar.set(name as string, rest.join('='));
}

async function realFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers ?? {});
  const cookies = cookieHeader();
  if (cookies) headers.set('cookie', cookies);
  const response = await nativeFetch(`${API}${path}`, { ...init, headers, redirect: 'manual' });
  absorbCookies(response);
  return response;
}

const sessions = new Map<string, Map<string, string>>();

/** Sign in once per account: the API limits sign-ins per account, and pages only need the cookie. */
async function signIn(email: string): Promise<void> {
  const cached = sessions.get(email);
  if (cached) {
    jar.clear();
    for (const [name, value] of cached) jar.set(name, value);
    return;
  }
  jar.clear();
  const response = await realFetch('/api/auth/sign-in', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'PrintyDemo2024!' }),
  });
  if (response.status === 429) throw new Error(`sign-in for ${email} is rate limited; wait a few minutes and retry`);
  if (response.status !== 200) throw new Error(`sign-in failed for ${email}: ${response.status}`);
  sessions.set(email, new Map(jar));
}

async function csrf(): Promise<string> {
  const response = await realFetch('/api/auth/me');
  if (!response.ok) throw new Error(`GET /auth/me → ${response.status}`);
  const body = (await response.json()) as { csrf_token?: string };
  return body.csrf_token ?? '';
}

async function get<T>(path: string): Promise<T> {
  const response = await realFetch(`/api${path}`);
  if (!response.ok) throw new Error(`GET ${path} → ${response.status}`);
  return (await response.json()) as T;
}

async function main(): Promise<void> {
  installDom();
  // The client calls `/api…` on its own origin; route those to the real API.
  const browserFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = typeof input === 'string' ? input : input.toString();
    const response = await realFetch(path, init);
    if (process.env.DEBUG_SMOKE) process.stdout.write(`      fetch ${(init?.method ?? 'GET').padEnd(4)} ${path} → ${response.status}\n`);
    return response;
  };
  Object.defineProperty(globalThis, 'fetch', { value: browserFetch, writable: true, configurable: true });

  const React = await import('react');
  // tsx compiles the page modules with the classic JSX runtime, which expects a global React.
  Object.defineProperty(globalThis, 'React', { value: React, writable: true, configurable: true });
  const { createRoot } = await import('react-dom/client');
  const { act } = React;
  const { MemoryRouter, Route, Routes } = await import('react-router-dom');
  const { SessionProvider } = await import('../apps/web/src/session.js');
  const publicPages = await import('../apps/web/src/pages/public.js');
  const customerPages = await import('../apps/web/src/pages/customer.js');
  const managerPages = await import('../apps/web/src/pages/manager.js');
  const printerPages = await import('../apps/web/src/pages/printer.js');
  const opsPages = await import('../apps/web/src/pages/ops.js');
  const { SignInPage } = await import('../apps/web/src/pages/auth.js');

  await signIn('manager@printy.test');
  const inbox = await get<Array<{ id: string }>>('/manager/requests');
  const managerRequestId = inbox[0]?.id ?? 'missing';
  const printers = await get<Array<{ printerId: string }>>(`/manager/printers?requestId=${managerRequestId}`);
  const printerId = printers[0]?.printerId ?? 'missing';

  await signIn('customer@printy.test');
  const customerRequests = await get<Array<{ id: string }>>('/customer/requests');
  const customerRequestId = customerRequests[0]?.id ?? 'missing';

  // Walk the seeded request far enough that the detail pages have real work to show:
  // quote → accept → pay → artwork → approve → offer → printer accepts.
  await signIn('manager@printy.test');
  await realFetch(`/api/manager/requests/${managerRequestId}/quotes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-csrf-token': await csrf() },
    body: JSON.stringify({ printerId, markupCents: 200000 }),
  });

  await signIn('customer@printy.test');
  const quoted = await get<Array<{ id: string; quote?: { id: string; version: number } | null }>>('/customer/requests');
  const quote = quoted.find((row) => row.id === customerRequestId)?.quote;
  let orderId = 'missing';
  if (quote) {
    const accepted = await realFetch(`/api/customer/quotes/${quote.id}/accept`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-csrf-token': await csrf() },
      body: JSON.stringify({ expectedVersion: quote.version }),
    });
    if (accepted.ok) orderId = ((await accepted.json()) as { orderId: string }).orderId;
    else process.stdout.write(`warning: accepting the demo quote returned ${accepted.status}\n`);
  }

  let assignmentId = 'missing';
  let artworkId = 'missing';
  if (orderId !== 'missing') {
    const started = await realFetch(`/api/customer/orders/${orderId}/payment/start`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-csrf-token': await csrf() },
      body: JSON.stringify({ phone: '0712345678' }),
    });
    if (started.ok) {
      const { attemptId } = (await started.json()) as { attemptId: string };
      await realFetch(`/api/dev/payments/${attemptId}/simulate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-csrf-token': await csrf() },
        body: JSON.stringify({ outcome: 'success' }),
      });
    }

    const form = new FormData();
    form.set('file', new Blob([Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF\n')], { type: 'application/pdf' }), 'menu.pdf');
    const upload = await realFetch(`/api/customer/artwork?orderId=${orderId}`, {
      method: 'POST',
      headers: { 'x-csrf-token': await csrf() },
      body: form,
    });
    if (upload.ok) {
      const body = (await upload.json()) as { id?: string; file?: { id: string } };
      artworkId = body.id ?? body.file?.id ?? 'missing';
    } else {
      process.stdout.write(`warning: artwork upload returned ${upload.status}\n`);
    }

    await signIn('manager@printy.test');
    if (artworkId !== 'missing') {
      await realFetch(`/api/manager/artwork/${artworkId}/review`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-csrf-token': await csrf() },
        body: JSON.stringify({ decision: 'approve' }),
      });
    }
    const offered = await realFetch(`/api/manager/orders/${orderId}/offers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-csrf-token': await csrf() },
      body: JSON.stringify({ printerId }),
    });
    if (offered.ok) {
      const body = (await offered.json()) as { assignmentId?: string; id?: string };
      assignmentId = body.assignmentId ?? body.id ?? 'missing';
    } else {
      process.stdout.write(`warning: offering the job returned ${offered.status}\n`);
    }

    if (assignmentId !== 'missing') {
      await signIn('printer@printy.test');
      await realFetch(`/api/printer/offers/${assignmentId}/respond`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-csrf-token': await csrf() },
        body: JSON.stringify({ decision: 'accept' }),
      });
    }
  }

  const cases: Case[] = [
    { role: 'public', path: '/', pattern: '/', expect: /Printy/ },
    { role: 'public', path: '/sign-in', pattern: '/sign-in', expect: /sign in/i },
    { role: 'customer', path: '/app/customer', pattern: 'app/customer', expect: /job/i },
    { role: 'customer', path: `/app/customer/requests/${customerRequestId}`, pattern: 'app/customer/requests/:id', expect: /./ },
    { role: 'customer', path: `/app/customer/orders/${orderId}`, pattern: 'app/customer/orders/:id', expect: /./ },
    { role: 'customer', path: '/new-request', pattern: 'new-request', expect: /./ },
    { role: 'manager', path: '/app/manager', pattern: 'app/manager', expect: /./ },
    { role: 'manager', path: `/app/manager/requests/${managerRequestId}`, pattern: 'app/manager/requests/:id', expect: /./ },
    { role: 'manager', path: '/app/manager/earnings', pattern: 'app/manager/earnings', expect: /./ },
    { role: 'manager', path: `/app/manager/orders/${orderId}`, pattern: 'app/manager/orders/:id', expect: /./ },
    { role: 'printer', path: '/app/printer', pattern: 'app/printer', expect: /./ },
    { role: 'printer', path: '/app/printer/rates', pattern: 'app/printer/rates', expect: /./ },
    { role: 'printer', path: '/app/printer/payouts', pattern: 'app/printer/payouts', expect: /./ },
    // The printer job route is addressed by order id; the API resolves the assignment from it.
    { role: 'printer', path: `/app/printer/jobs/${orderId}`, pattern: 'app/printer/jobs/:id', expect: orderId === 'missing' ? /not found/i : /./ },
    { role: 'ops', path: '/app/ops', pattern: 'app/ops', expect: /./ },
    { role: 'ops', path: '/app/ops/verifications', pattern: 'app/ops/verifications', expect: /./ },
    { role: 'ops', path: '/app/ops/payments', pattern: 'app/ops/payments', expect: /./ },
    { role: 'ops', path: '/app/ops/orders', pattern: 'app/ops/orders', expect: /./ },
    { role: 'ops', path: '/app/ops/audit', pattern: 'app/ops/audit', expect: /./ },
  ];

  if (process.env.SMOKE_ONLY) {
    const only = process.env.SMOKE_ONLY;
    const kept = cases.filter((testCase) => testCase.path.startsWith(only));
    cases.splice(0, cases.length, ...kept);
  }

  const elements: Record<string, Record<string, () => JSX.Element>> = {
    public: { '/': publicPages.LandingPage, '/sign-in': SignInPage },
    customer: {
      'app/customer': customerPages.CustomerHome,
      'app/customer/requests/:id': customerPages.CustomerRequestPage,
      'app/customer/orders/:id': customerPages.CustomerOrderPage,
      'new-request': customerPages.NewRequestPage,
    },
    manager: {
      'app/manager': managerPages.ManagerHome,
      'app/manager/requests/:id': managerPages.ManagerRequestPage,
      'app/manager/earnings': managerPages.ManagerEarningsPage,
      'app/manager/orders/:id': managerPages.ManagerOrderPage,
    },
    printer: {
      'app/printer': printerPages.PrinterHome,
      'app/printer/rates': printerPages.PrinterRatesPage,
      'app/printer/payouts': printerPages.PrinterPayoutsPage,
      'app/printer/jobs/:id': printerPages.PrinterJobPage,
    },
    ops: {
      'app/ops': opsPages.OpsHome,
      'app/ops/verifications': opsPages.OpsVerificationsPage,
      'app/ops/payments': opsPages.OpsPaymentsPage,
      'app/ops/orders': opsPages.OpsOrdersPage,
      'app/ops/audit': opsPages.OpsAuditPage,
    },
  };

  const originalError = console.error;
  console.error = (...args: unknown[]) => {
    consoleErrors.push(args.map((a) => (a instanceof Error ? a.stack ?? a.message : String(a))).join(' '));
    originalError(...args);
  };

  for (const testCase of cases) {
    const Component = elements[testCase.role]?.[testCase.pattern];
    if (!Component) {
      failures.push(`${testCase.path}: no component registered for ${testCase.pattern}`);
      continue;
    }
    if (testCase.role !== 'public') await signIn(`${testCase.role}@printy.test`);
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          <MemoryRouter initialEntries={[testCase.path]}>
            <SessionProvider>
              <Routes>
                <Route path={testCase.pattern} element={React.createElement(Component)} />
              </Routes>
            </SessionProvider>
          </MemoryRouter>,
        );
      });
      // Let the page's own fetches land: each act tick flushes the updates they schedule, so a
      // page that never leaves its loading state is reported instead of hanging here.
      for (let tick = 0; tick < 40 && (container.textContent ?? '').trim().length < 40; tick += 1) {
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 50));
        });
      }
      const text = container.textContent ?? '';
      if (text.trim().length < 40) failures.push(`${testCase.path}: rendered almost nothing (${JSON.stringify(text.trim())})`);
      else if (!testCase.expect.test(text)) failures.push(`${testCase.path}: missing expected copy ${testCase.expect}`);
      else process.stdout.write(`ok  ${testCase.path}\n`);
    } catch (error) {
      failures.push(`${testCase.path}: threw ${(error as Error).message}`);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  }

  console.error = originalError;

  if (consoleErrors.length > 0) {
    process.stdout.write(`\n${consoleErrors.length} console error(s) during render:\n`);
    for (const message of consoleErrors.slice(0, 5)) process.stdout.write(`  ${message.split('\n')[0]}\n`);
  }
  if (failures.length > 0) {
    process.stdout.write(`\n${failures.length} page(s) failed:\n`);
    for (const failure of failures) process.stdout.write(`  ${failure}\n`);
    process.exitCode = 1;
    return;
  }
  process.stdout.write(`\n${cases.length} pages rendered with live data.\n`);
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
