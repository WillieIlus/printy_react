import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { api, shortDate, type QuotePublic } from '../api.js';
import { useSession } from '../session.js';
import { Button, Card, DataState, Empty, ErrorNote, Field, Money, Note, PageTitle, StageBadge, useApi } from '../ui.js';

interface Catalogue {
  products: Array<{ code: string; label: string; detail: string }>;
  papers: Array<{ code: string; label: string }>;
  gsm: number[];
  finishing: Array<{ code: string; label: string }>;
  speeds: Array<{ code: string; label: string }>;
}

interface Estimate {
  matched: boolean;
  low_cents?: number;
  high_cents?: number;
  message?: string;
  note?: string;
}

function Estimator(): JSX.Element {
  const catalogue = useApi<Catalogue>('/public/catalogue');
  const [spec, setSpec] = useState({
    productCode: 'flyers-a5',
    paperCode: 'gloss',
    gsm: 130,
    sides: 2,
    quantity: 500,
    finishing: ['cutting'],
    speed: 'standard' as 'standard' | 'faster' | 'fastest',
  });
  const [estimate, setEstimate] = useState<Estimate | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!catalogue.data) return;
    const product = catalogue.data.products.find((entry) => entry.code === spec.productCode);
    if (product && spec.productCode === 'business-cards') {
      setSpec((value) => ({ ...value, gsm: 350, sides: 1 }));
    }
  }, [catalogue.data, spec.productCode]);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      setEstimate(await api<Estimate>('/public/estimate', { body: spec }));
    } catch (caught) {
      setError(caught);
      setEstimate(null);
    } finally {
      setBusy(false);
    }
  };

  const toggleFinishing = (code: string) => {
    setSpec((value) => ({
      ...value,
      finishing: value.finishing.includes(code) ? value.finishing.filter((item) => item !== code) : [...value.finishing, code],
    }));
  };

  return (
    <Card title="What would it cost?">
      <DataState state={catalogue}>
        {catalogue.data ? (
          <form
            className="stack"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <div className="grid-2">
              <Field label="Product">
                <select value={spec.productCode} onChange={(event) => setSpec({ ...spec, productCode: event.target.value })}>
                  {catalogue.data.products.map((product) => (
                    <option key={product.code} value={product.code}>
                      {product.label} — {product.detail}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Quantity">
                <input
                  type="number"
                  min={1}
                  value={spec.quantity}
                  onChange={(event) => setSpec({ ...spec, quantity: Number(event.target.value) })}
                />
              </Field>
              <Field label="Paper">
                <select value={spec.paperCode} onChange={(event) => setSpec({ ...spec, paperCode: event.target.value })}>
                  {catalogue.data.papers.map((paper) => (
                    <option key={paper.code} value={paper.code}>
                      {paper.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Weight">
                <select value={spec.gsm} onChange={(event) => setSpec({ ...spec, gsm: Number(event.target.value) })}>
                  {catalogue.data.gsm.map((gsm) => (
                    <option key={gsm} value={gsm}>
                      {gsm}gm
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Sides">
                <select value={spec.sides} onChange={(event) => setSpec({ ...spec, sides: Number(event.target.value) })}>
                  <option value={1}>One side</option>
                  <option value={2}>Two sides</option>
                </select>
              </Field>
              <Field label="Speed" hint="Faster means a production surcharge, not a different price.">
                <select value={spec.speed} onChange={(event) => setSpec({ ...spec, speed: event.target.value as typeof spec.speed })}>
                  {catalogue.data.speeds.map((speed) => (
                    <option key={speed.code} value={speed.code}>
                      {speed.label}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <fieldset className="stack-sm" style={{ border: 'none', padding: 0, margin: 0 }}>
              <legend className="field-label">Finishing</legend>
              <div className="row">
                {catalogue.data.finishing.map((finishing) => (
                  <label key={finishing.code} className="chip">
                    <input
                      type="checkbox"
                      checked={spec.finishing.includes(finishing.code)}
                      onChange={() => toggleFinishing(finishing.code)}
                      style={{ width: 'auto' }}
                    />
                    {finishing.label}
                  </label>
                ))}
              </div>
            </fieldset>
            <Button type="submit" loading={busy}>
              Get an indicative range
            </Button>
          </form>
        ) : null}
      </DataState>
      <div className="stack-sm" style={{ marginTop: '0.9rem' }}>
        <ErrorNote error={error} />
        {estimate ? (
          estimate.matched ? (
            <div className="estimate-result">
              <span className="stat-label">Likely range</span>
              <span className="price">
                <Money cents={estimate.low_cents} /> – <Money cents={estimate.high_cents} />
              </span>
              <span className="muted small">{estimate.note}</span>
            </div>
          ) : (
            <Note tone="warn">{estimate.message}</Note>
          )
        ) : null}
      </div>
    </Card>
  );
}

export function LandingPage(): JSX.Element {
  const { me } = useSession();
  return (
    <div className="container">
      <section className="hero">
        <div>
          <p className="eyebrow">Print, brokered properly</p>
          <h1>Someone you can call owns your print job.</h1>
          <p className="lede">
            A Printy manager prices your job, finds a vetted shop, and stays on the order until it lands. You see one
            price and one person. The shop, the margin and the split stay behind the curtain — enforced on the server,
            not hidden in the interface.
          </p>
          <div className="row" style={{ marginTop: '1.2rem' }}>
            {me?.user ? (
              <Link className="btn btn-primary" to={me.user.role === 'customer' ? '/new-request' : '/app/customer'}>
                Start a request
              </Link>
            ) : (
              <>
                <Link className="btn btn-primary" to="/register">
                  Create an account
                </Link>
                <Link className="btn btn-secondary" to="/sign-in">
                  I have an account
                </Link>
              </>
            )}
            <Link className="btn btn-ghost" to="/track">
              Track an order
            </Link>
          </div>
        </div>
        <aside className="hero-art" aria-label="Example quote">
          <div className="row-between">
            <div>
              <p className="eyebrow" style={{ marginBottom: 0 }}>
                Quote · v2
              </p>
              <h2>500 × A5 flyers</h2>
            </div>
            <StageBadge stage="ready_to_start" label="Ready" />
          </div>
          <ul className="quote-lines" style={{ marginTop: '0.9rem' }}>
            <li>
              <span>Printing and paper</span>
              <Money cents={640000} />
            </li>
            <li>
              <span>Cutting</span>
              <Money cents={40000} />
            </li>
            <li>
              <span>Setup</span>
              <Money cents={80000} />
            </li>
            <li className="total">
              <span>Your price</span>
              <Money cents={760000} />
            </li>
          </ul>
          <p className="muted small" style={{ marginTop: '0.7rem' }}>
            Printer payout, manager commission and the platform fee are never sent to this page.
          </p>
        </aside>
      </section>

      <section id="how" className="stack" style={{ marginTop: '1rem' }}>
        <h2>How a Printy job actually runs</h2>
        <div className="grid-2">
          {[
            ['1 · You describe the job', 'Product, paper, quantity, finishing and where it should land. No price guessing.'],
            ['2 · Your manager prices it', 'A quote is built from a real shop rate card, then locked into a version. Old versions are superseded, never silently edited.'],
            ['3 · You pay for that version', 'Payment is confirmed only by signed provider evidence, matched to the amount we expected.'],
            ['4 · Artwork, production, delivery', 'Artwork is approved before production, the shop is assigned privately, and a delivery code closes the order.'],
          ].map(([title, body]) => (
            <Card key={title}>
              <h3>{title}</h3>
              <p className="muted">{body}</p>
            </Card>
          ))}
        </div>
      </section>

      <section style={{ marginTop: '2rem' }} className="split">
        <Estimator />
        <Card title="What we will not pretend">
          <ul className="stack-sm" style={{ paddingLeft: '1.1rem', margin: 0 }}>
            <li>An estimate is a range from published rates. A shop rate card cannot price a bespoke spec, so we say so instead of inventing a number.</li>
            <li>Payments in this build run on a simulator. A live M-Pesa path is written but switched off until the provider credentials and a real merchant account exist.</li>
            <li>Printy does not call itself an escrow. Money handling needs a legal model before that word is used.</li>
          </ul>
        </Card>
      </section>
    </div>
  );
}

export function PublicQuotePage(): JSX.Element {
  const { token } = useParams<{ token: string }>();
  const quote = useApi<QuotePublic>(token ? `/public/quotes/${token}` : null);
  const { me } = useSession();
  const [accepting, setAccepting] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [accepted, setAccepted] = useState<{ orderId: string; reference: string } | null>(null);

  const accept = async () => {
    if (!quote.data) return;
    setAccepting(true);
    setError(null);
    try {
      const result = await api<{ orderId: string; reference: string }>(`/customer/quotes/${quote.data.quote_id}/accept`, {
        body: { expectedVersion: quote.data.version },
      });
      setAccepted(result);
    } catch (caught) {
      setError(caught);
    } finally {
      setAccepting(false);
    }
  };

  return (
    <div className="container-narrow stack">
      <DataState state={quote}>
        {quote.data ? (
          <>
            <PageTitle title={`Quote v${quote.data.version}`} subtitle={`For ${quote.data.request.quantity} × ${quote.data.request.product_code.replace(/-/g, ' ')}`} />
            <Card>
              <div className="row-between">
                <div>
                  <span className="stat-label">Total, all in</span>
                  <p className="price">
                    <Money cents={quote.data.total_cents} />
                  </p>
                </div>
                <div className="stack-sm" style={{ textAlign: 'right' }}>
                  <StageBadge stage={quote.data.status === 'sent' ? 'ready_to_start' : quote.data.status} label={quote.data.status} />
                  <span className="muted small">Expires {shortDate(quote.data.expires_at)}</span>
                </div>
              </div>
              <ul className="quote-lines" style={{ marginTop: '1rem' }}>
                {quote.data.lines.map((line) => (
                  <li key={line.label}>
                    <span>{line.label}</span>
                    <Money cents={line.amount_cents} />
                  </li>
                ))}
                <li className="total">
                  <span>Total</span>
                  <Money cents={quote.data.total_cents} />
                </li>
              </ul>
              <dl className="kv" style={{ marginTop: '1rem' }}>
                <dt>Manager</dt>
                <dd>
                  {quote.data.manager.name} {quote.data.manager.verified ? '· verified' : ''}
                </dd>
                <dt>Ready by</dt>
                <dd>{shortDate(quote.data.ready_by)}</dd>
                <dt>Reference</dt>
                <dd className="mono">{quote.data.request.reference}</dd>
              </dl>
              <div className="stack-sm" style={{ marginTop: '1.2rem' }}>
                <ErrorNote error={error} />
                {accepted ? (
                  <Note tone="ok">
                    Accepted. Order <strong>{accepted.reference}</strong> is waiting for payment.{' '}
                    {me?.user ? <Link to={`/app/customer/orders/${accepted.orderId}`}>Pay now</Link> : null}
                  </Note>
                ) : quote.data.can_accept ? (
                  me?.user?.role === 'customer' ? (
                    <Button onClick={() => void accept()} loading={accepting}>
                      Accept this quote
                    </Button>
                  ) : (
                    <Note tone="info">
                      <Link to={`/sign-in?next=${encodeURIComponent(`/q/${token ?? ''}`)}`}>Sign in</Link> to accept this quote.
                      Only the customer who made the request can accept it.
                    </Note>
                  )
                ) : (
                  <Note tone="warn">This version can no longer be accepted. Ask your manager for the current version.</Note>
                )}
              </div>
            </Card>
            <p className="muted small">
              This page shows a price and a delivery date. It never contains shop identity, production cost, or the split
              between the shop, your manager and Printy.
            </p>
          </>
        ) : null}
      </DataState>
    </div>
  );
}

interface TrackResult {
  reference: string;
  stage: string;
  product: string;
  quantity: number;
  ready_by: string | null;
  created_at: string;
  dispatched_at: string | null;
  delivered_at: string | null;
  completed_at: string | null;
}

export function TrackPage(): JSX.Element {
  const params = useParams<{ reference?: string }>();
  const [reference, setReference] = useState(params.reference ?? '');
  const [result, setResult] = useState<TrackResult | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const search = async (value: string) => {
    if (!value.trim()) return;
    setBusy(true);
    setError(null);
    try {
      setResult(await api<TrackResult>(`/public/track/${encodeURIComponent(value.trim())}`));
    } catch (caught) {
      setError(caught);
      setResult(null);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (params.reference) void search(params.reference);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.reference]);

  return (
    <div className="container-narrow stack">
      <PageTitle title="Track an order" subtitle="Enter the reference from your receipt, for example ORD-2026-0001." />
      <Card>
        <form
          className="row"
          onSubmit={(event) => {
            event.preventDefault();
            void search(reference);
          }}
        >
          <div style={{ flex: 1 }}>
            <Field label="Order reference">
              <input value={reference} onChange={(event) => setReference(event.target.value)} placeholder="ORD-…" />
            </Field>
          </div>
          <Button type="submit" loading={busy}>
            Find order
          </Button>
        </form>
      </Card>
      <ErrorNote error={error} />
      {result ? (
        <Card title={result.reference}>
          <div className="row-between">
            <StageBadge stage={result.stage} />
            <span className="muted small">
              {result.quantity} × {result.product}
            </span>
          </div>
          <dl className="kv" style={{ marginTop: '0.9rem' }}>
            <dt>Placed</dt>
            <dd>{shortDate(result.created_at)}</dd>
            <dt>Ready by</dt>
            <dd>{shortDate(result.ready_by)}</dd>
            <dt>Dispatched</dt>
            <dd>{shortDate(result.dispatched_at)}</dd>
            <dt>Delivered</dt>
            <dd>{shortDate(result.delivered_at)}</dd>
          </dl>
          <p className="muted small" style={{ marginTop: '0.8rem' }}>
            Tracking shows progress only — no names, no contact details, no amounts.
          </p>
        </Card>
      ) : (
        <Empty title="Nothing to show yet">Order tracking stays deliberately thin: status and dates.</Empty>
      )}
    </div>
  );
}

export function VerifyPage(): JSX.Element {
  const [params] = useSearchParams();
  const [state, setState] = useState<'idle' | 'working' | 'done' | 'error'>('idle');
  const [message, setMessage] = useState('');
  const token = params.get('token');

  useEffect(() => {
    if (!token) {
      setState('error');
      setMessage('This link is missing its token.');
      return;
    }
    setState('working');
    api('/auth/verify-email', { body: { token } })
      .then(() => {
        setState('done');
        setMessage('Your email is confirmed. You can start a request now.');
      })
      .catch((error: unknown) => {
        setState('error');
        setMessage(error instanceof Error ? error.message : 'That link did not work.');
      });
  }, [token]);

  return (
    <div className="auth-card stack">
      <Card title="Confirm your email">
        {state === 'working' ? <p className="muted">Confirming…</p> : null}
        {state === 'done' ? <Note tone="ok">{message}</Note> : null}
        {state === 'error' ? <Note tone="danger">{message}</Note> : null}
        <div className="row" style={{ marginTop: '1rem' }}>
          <Link className="btn btn-primary" to="/sign-in">
            Go to sign in
          </Link>
        </div>
      </Card>
    </div>
  );
}
