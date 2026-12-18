/**
 * Captures each screen of the running app as real DOM, with real API data.
 *
 * There is no browser engine in this sandbox (no Chromium, no system libs, and the
 * browser CDNs are blocked), so this renders the *actual built bundle* in jsdom
 * against the *live API* and serialises the resulting markup. The output is an HTML
 * page atlas the browser paints with the app's own stylesheet — the same DOM a
 * browser would draw, not a hand-written mock.
 *
 * Usage: node scripts/capture-screens.mjs   (API must be up on :4000 + dist built)
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';

const BASE = process.env.PRINTY_BASE ?? 'http://localhost:4000';
/** Node's own fetch, pinned before the page globals are installed (the stub would otherwise recurse). */
const nativeFetch = globalThis.fetch;
const root = path.resolve(import.meta.dirname, '..');
const distDir = path.join(root, 'apps/web/dist');
const jsFile = readFileSync(path.join(root, 'apps/web/dist/index.html'), 'utf8').match(/assets\/(index-[^"]+\.js)/)[1];
const cssFile = readFileSync(path.join(root, 'apps/web/dist/index.html'), 'utf8').match(/assets\/(index-[^"]+\.css)/)[1];
const bundle = pathToFileURL(path.join(distDir, 'assets', jsFile)).href;
const css = readFileSync(path.join(distDir, 'assets', cssFile), 'utf8');

async function api(pathname, init = {}, cookie = '') {
  const headers = { ...(init.headers ?? {}) };
  if (cookie) headers.cookie = cookie;
  if (init.body) headers['content-type'] = 'application/json';
  const res = await nativeFetch(BASE + pathname, { ...init, headers });
  const text = await res.text();
  const setCookie = res.headers.getSetCookie?.() ?? [];
  return { status: res.status, body: text ? JSON.parse(text) : null, setCookie };
}

async function signIn(email) {
  const r = await api('/api/auth/sign-in', { method: 'POST', body: JSON.stringify({ email, password: 'PrintyDemo2024!' }) });
  if (r.status !== 200) throw new Error(`sign-in failed for ${email}: ${r.status}`);
  const pair = r.setCookie.map((c) => c.split(';')[0]).join('; ');
  return { cookie: pair, csrf: r.body.csrf_token };
}

/** Render one route in jsdom and return { html, title } once it has settled. */
async function render(route, cookie) {
  const dom = new JSDOM('<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div></body></html>', {
    url: BASE + route,
    pretendToBeVisual: true,
  });
  const w = dom.window;
  for (const key of Object.getOwnPropertyNames(w)) {
    if (!(key in globalThis)) {
      try {
        globalThis[key] = w[key];
      } catch {
        /* read-only globals (e.g. crypto) keep the Node version */
      }
    }
  }
  for (const [key, value] of Object.entries({ window: w, document: w.document, navigator: w.navigator })) {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  if (!w.matchMedia) w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  if (!w.ResizeObserver) w.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  if (!w.IntersectionObserver) w.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
  w.scrollTo = () => {};

  // Track in-flight API calls so we screenshot a settled screen, never a spinner.
  let inflight = 0;
  let lastActivity = Date.now();
  const fetchStub = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const headers = { ...(init.headers ?? {}), cookie };
    inflight += 1;
    lastActivity = Date.now();
    try {
      return await nativeFetch(new URL(url, BASE).toString(), { ...init, headers });
    } finally {
      inflight -= 1;
      lastActivity = Date.now();
    }
  };
  w.fetch = fetchStub;
  globalThis.fetch = fetchStub;

  const startedAt = Date.now();
  await import(`${bundle}?route=${encodeURIComponent(route)}`);

  const deadline = startedAt + 20000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100));
    const quietFor = Date.now() - lastActivity;
    const warmedUp = Date.now() - startedAt > 900;
    if (warmedUp && inflight === 0 && quietFor > 700) break;
  }
  const text = w.document.body.textContent ?? '';
  const loading = /Loading/i.test(text);
  const html = w.document.body.innerHTML;
  dom.window.close();
  return { html, loading, chars: text.replace(/\s+/g, ' ').trim().length };
}

const manager = await signIn('manager@printy.test');
const customer = await signIn('customer@printy.test');
const printer = await signIn('printer@printy.test');
const ops = await signIn('ops@printy.test');

const managerInbox = await api('/api/manager/requests', {}, manager.cookie);
const requestId = managerInbox.body[0].id;
const requestRef = managerInbox.body[0].reference;
const customerRequests = await api('/api/customer/requests', {}, customer.cookie);
const customerRequestId = customerRequests.body[0].id;
const customerOrders = await api('/api/customer/orders', {}, customer.cookie).catch(() => ({ body: [] }));
const opsOrders = await api('/api/ops/orders?limit=50', {}, ops.cookie);
const orderId = opsOrders.body[0]?.id;
const printerAssignments = await api('/api/printer/assignments', {}, printer.cookie).catch(() => ({ body: [] }));

const screens = [
  { group: 'Public', title: 'Landing', route: '/', blurb: 'Marketing page: pricing catalogue, how it works, sign-in entry point.', cookie: '' },
  { group: 'Public', title: 'Sign in', route: '/sign-in', blurb: 'One form for all four roles; errors are uniform whether or not the account exists.', cookie: '' },
  { group: 'Public', title: `Track an order (${requestRef ?? 'REQ-…'})`, route: `/track/${requestRef ?? ''}`, blurb: 'Anonymous tracking by reference — no account needed.', cookie: '' },
  { group: 'Customer', title: 'My jobs', route: '/app/customer', blurb: 'Every request and order this customer owns, with current stage.', cookie: customer.cookie },
  { group: 'Customer', title: 'Request detail', route: `/app/customer/requests/${customerRequestId}`, blurb: 'Quotes received, accept or decline, and what happens next.', cookie: customer.cookie },
  { group: 'Manager', title: 'Inbox', route: '/app/manager', blurb: 'Incoming print requests with production cost and headroom before quoting.', cookie: manager.cookie },
  { group: 'Manager', title: 'Quote composer', route: `/app/manager/requests/${requestId}`, blurb: 'Pick a printer, set the markup; the floor and cap are enforced by the API.', cookie: manager.cookie },
  { group: 'Manager', title: 'Earnings', route: '/app/manager/earnings', blurb: 'Margin earned per completed order, paid out on a schedule.', cookie: manager.cookie },
  { group: 'Printer', title: 'Offers & jobs', route: '/app/printer', blurb: 'Assigned jobs, the production checklist, and handover code entry.', cookie: printer.cookie },
  { group: 'Printer', title: 'Rate card', route: '/app/printer/rates', blurb: 'Per-product production costs that set every quote floor.', cookie: printer.cookie },
  { group: 'Ops', title: 'Overview', route: '/app/ops', blurb: 'Platform health: orders in flight, disputes, payouts due.', cookie: ops.cookie },
  { group: 'Ops', title: 'Audit log', route: '/app/ops/audit', blurb: 'Every state change with actor, order and timestamp.', cookie: ops.cookie },
];

const captured = [];
for (const screen of screens) {
  process.stdout.write(`capturing ${screen.title} (${screen.route}) … `);
  try {
    const { html, loading, chars } = await render(screen.route, screen.cookie);
    captured.push({ ...screen, html, ok: !loading });
    const snippet = (html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() || '').slice(0, 110);
    console.log(`${html.length} bytes, ${chars} chars${loading ? ' — STILL LOADING' : ''}\n      ${snippet}`);
  } catch (error) {
    captured.push({ ...screen, html: `<pre class="capture-error">${String(error)}</pre>`, ok: false });
    console.log(`FAILED: ${error}`);
  }
}

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const sections = captured
  .map(
    (s) => `  <section class="shot" id="${s.route.replace(/[^a-z0-9]+/gi, '-') || 'home'}">
    <div class="shot-head">
      <div>
        <p class="kicker">${esc(s.group)}</p>
        <h2>${esc(s.title)}</h2>
        <p class="blurb">${esc(s.blurb)}</p>
      </div>
      <code>${esc(s.route)}</code>
    </div>
    <div class="frame">${s.html}</div>
  </section>`,
  )
  .join('\n');

const index = captured
  .map((s) => `      <li><a href="#${s.route.replace(/[^a-z0-9]+/gi, '-') || 'home'}"><span>${esc(s.group)}</span> ${esc(s.title)}</a></li>`)
  .join('\n');

const page = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Printy — screen atlas</title>
<style>
${css}
  body.atlas { background: #0b0f14; margin: 0; padding: 32px 0 96px; }
  .atlas-wrap { max-width: 1180px; margin: 0 auto; padding: 0 24px; }
  .atlas-title { color: #f5f7fa; font: 700 30px/1.2 system-ui, sans-serif; margin: 0 0 8px; }
  .atlas-note { color: #93a1b1; font: 15px/1.6 system-ui, sans-serif; max-width: 70ch; margin: 0 0 24px; }
  .atlas-note code { color: #cfe3ff; }
  .atlas-list { columns: 2; column-gap: 32px; margin: 0 0 40px; padding: 0; list-style: none; }
  .atlas-list a { color: #cfe3ff; text-decoration: none; font: 14px/1.9 system-ui, sans-serif; }
  .atlas-list a:hover { text-decoration: underline; }
  .atlas-list span { display: inline-block; min-width: 82px; color: #7f8fa1; font-size: 12px; text-transform: uppercase; letter-spacing: .08em; }
  .shot { margin: 0 0 44px; }
  .shot-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 24px; margin: 0 0 12px; padding: 0 4px; }
  .shot-head h2 { color: #f5f7fa; font: 600 20px/1.3 system-ui, sans-serif; margin: 2px 0 4px; }
  .kicker { color: #7f8fa1; font: 600 11px/1 system-ui, sans-serif; letter-spacing: .12em; text-transform: uppercase; margin: 0; }
  .blurb { color: #9fb0c2; font: 14px/1.5 system-ui, sans-serif; margin: 0; max-width: 62ch; }
  .shot-head code { color: #9fb0c2; font: 12px/1.4 ui-monospace, monospace; background: #131b24; padding: 6px 10px; border-radius: 6px; white-space: nowrap; }
  .frame { background: #fff; border-radius: 12px; overflow: hidden; box-shadow: 0 18px 48px rgba(0,0,0,.45); }
  .frame .app-shell { min-height: 0; }
  .capture-error { color: #b3261e; padding: 24px; font: 13px/1.5 ui-monospace, monospace; }
</style>
</head>
<body class="atlas">
<div class="atlas-wrap">
  <h1 class="atlas-title">Printy — screen atlas</h1>
  <p class="atlas-note">These are <strong>live DOM captures</strong>, not pixel screenshots: the real built bundle was rendered against the running API in jsdom, and your browser is painting the app's own stylesheet over the result. Data, money and names are from the seeded demo database. Links and buttons are inert here — use the app preview to interact.</p>
  <ul class="atlas-list">
${index}
  </ul>
${sections}
</div>
</body>
</html>
`;

mkdirSync(path.join(root, 'screenshots'), { recursive: true });
writeFileSync(path.join(root, 'screenshots/atlas.html'), page);
const failed = captured.filter((s) => !s.ok).length;
console.log(`\nwrote screenshots/atlas.html — ${captured.length} screens, ${failed} failed`);
if (failed) process.exitCode = 1;
