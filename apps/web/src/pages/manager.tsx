import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, dateTime, formatKes, shortDate, type OrderView, type RequestSummary } from '../api.js';
import { Button, Card, DataState, Empty, ErrorNote, Field, Money, Note, PageTitle, StageBadge, Timeline, useApi } from '../ui.js';

interface EligiblePrinter {
  printerId: string;
  shopName: string;
  productionCostCents: number;
  leadDays: number;
  lines: Array<{ label: string; amountCents: number }>;
}

interface QuotePreview {
  productionCostCents: number;
  markupCents: number;
  clientTotalCents: number;
  shopPayoutCents: number;
  managerPayoutCents: number;
  platformFeeCents: number;
  tier: string;
  feeWaived: boolean;
  minimumMarkupCents: number;
  lines: Array<{ code: string; label: string; amountCents: number }>;
  readyBy: string;
}

export function ManagerHome(): JSX.Element {
  const requests = useApi<RequestSummary[]>('/manager/requests');
  const profile = useApi<{ profile: { business_name: string; verification_status: string } | null }>('/manager/profile');

  return (
    <div className="container stack">
      <PageTitle title="Your inbox" subtitle="You own the customer relationship. Every price and every message goes through you." />
      {profile.data?.profile?.verification_status !== 'verified' ? (
        <Note tone="warn">Your manager account is still being verified. You cannot send quotes until Printy operations approves it.</Note>
      ) : null}
      <DataState state={requests}>
        {requests.data && requests.data.length === 0 ? (
          <Empty title="No requests assigned to you yet">
            Customers choose a manager, or Printy assigns the manager with the lightest workload.
          </Empty>
        ) : null}
        <div className="stack">
          {requests.data?.map((request) => (
            <Card key={request.id}>
              <div className="row-between">
                <div>
                  <h3>
                    {request.quantity} × {String(request.product).replace(/-/g, ' ')}
                  </h3>
                  <p className="muted small">
                    {request.reference} · {request.customer_first_name ?? 'Customer'} · {shortDate(request.created_at)}
                  </p>
                </div>
                <div style={{ textAlign: 'right' }} className="stack-sm">
                  <StageBadge stage={request.order?.stage ?? request.status} label={(request.order?.stage ?? request.status).replace(/_/g, ' ')} />
                  {request.quote ? (
                    <span className="price-sm">
                      <Money cents={request.quote.total_cents} /> · v{request.quote.version}
                    </span>
                  ) : (
                    <span className="muted small">Needs pricing</span>
                  )}
                </div>
              </div>
              <div className="row" style={{ marginTop: '0.8rem' }}>
                <Link className="btn btn-primary btn-sm" to={`/app/manager/requests/${request.id}`}>
                  {request.quote ? 'Open request' : 'Price this job'}
                </Link>
                {request.order ? (
                  <Link className="btn btn-secondary btn-sm" to={`/app/manager/orders/${request.order.id}`}>
                    Manage order
                  </Link>
                ) : null}
              </div>
            </Card>
          ))}
        </div>
      </DataState>
    </div>
  );
}

interface RequestDetail {
  id: string;
  reference: string;
  status: string;
  product: string;
  spec: { finishing?: string[]; gsm: number; sides: number; paperCode: string; speed: string };
  quantity: number;
  delivery_location: string;
  notes: string;
  target_date: string | null;
  created_at: string;
  customer: { first_name: string; is_origin_client: boolean };
  quotes: Array<{ id: string; version: number; status: string; client_total_cents: number; expires_at: string }>;
}

export function ManagerRequestPage(): JSX.Element {
  const { id } = useParams<{ id: string }>();
  const request = useApi<RequestDetail>(id ? `/manager/requests/${id}` : null);
  const printers = useApi<EligiblePrinter[]>(id ? `/manager/printers?requestId=${id}` : null);
  const [printerId, setPrinterId] = useState('');
  const [markupKes, setMarkupKes] = useState('2500');
  const [preview, setPreview] = useState<QuotePreview | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);

  useEffect(() => {
    if (!printerId && printers.data && printers.data.length > 0) setPrinterId(printers.data[0]?.printerId ?? '');
  }, [printers.data, printerId]);

  const markupCents = useMemo(() => {
    const value = Number(markupKes.replace(/[^0-9.]/g, ''));
    return Number.isFinite(value) ? Math.round(value * 100) : 0;
  }, [markupKes]);

  const doPreview = async () => {
    setBusy('preview');
    setError(null);
    try {
      setPreview(await api<QuotePreview>(`/manager/requests/${id}/quote-preview`, { body: { printerId, markupCents } }));
    } catch (caught) {
      setPreview(null);
      setError(caught);
    } finally {
      setBusy(null);
    }
  };

  const send = async () => {
    setBusy('send');
    setError(null);
    try {
      const result = await api<{ quoteId: string; version: number; public_token: string }>(`/manager/requests/${id}/quotes`, {
        body: { printerId, markupCents },
      });
      setSent(`Quote v${result.version} sent. Share the customer link below.`);
      request.reload();
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(null);
    }
  };

  const latest = request.data?.quotes[0];

  return (
    <div className="container stack">
      <DataState state={request}>
        {request.data ? (
          <>
            <PageTitle
              title={`${request.data.quantity} × ${request.data.product.replace(/-/g, ' ')}`}
              subtitle={`${request.data.reference} · ${request.data.customer.first_name}${request.data.customer.is_origin_client ? ' (your client)' : ''}`}
              actions={<StageBadge stage={request.data.status} />}
            />
            <div className="split">
              <div className="stack">
                <Card title={latest ? `Latest quote · v${latest.version}` : 'Build a quote'}>
                  <DataState state={printers}>
                    {printers.data && printers.data.length === 0 ? (
                      <Note tone="warn">No live printer can produce this spec right now. Ask Printy operations for help sourcing it.</Note>
                    ) : null}
                    <div className="stack">
                      <Field label="Printer" hint="Only verified, live shops whose rate card covers this spec are listed.">
                        <select value={printerId} onChange={(event) => setPrinterId(event.target.value)}>
                          {printers.data?.map((printer) => (
                            <option key={printer.printerId} value={printer.printerId}>
                              {printer.shopName} · cost {formatKes(printer.productionCostCents)} · {printer.leadDays} days
                            </option>
                          ))}
                        </select>
                      </Field>
                      <Field label="Your markup (KES)" hint="Total client price = printer cost + your markup. Printy's fee comes out of the margin, never on top.">
                        <input value={markupKes} onChange={(event) => setMarkupKes(event.target.value)} inputMode="decimal" />
                      </Field>
                      <div className="row">
                        <Button variant="secondary" onClick={() => void doPreview()} loading={busy === 'preview'}>
                          Preview split
                        </Button>
                        <Button onClick={() => void send()} loading={busy === 'send'} disabled={!printerId}>
                          Send quote
                        </Button>
                      </div>
                    </div>
                  </DataState>
                  <ErrorNote error={error} />
                  {sent ? <Note tone="ok">{sent}</Note> : null}
                  {preview ? (
                    <div className="stack-sm" style={{ marginTop: '1rem' }}>
                      <ul className="quote-lines">
                        {preview.lines.map((line) => (
                          <li key={line.code}>
                            <span>{line.label}</span>
                            <Money cents={line.amountCents} />
                          </li>
                        ))}
                        <li>
                          <span>Your markup</span>
                          <Money cents={preview.markupCents} />
                        </li>
                        <li className="total">
                          <span>Client pays</span>
                          <Money cents={preview.clientTotalCents} />
                        </li>
                      </ul>
                      <dl className="kv">
                        <dt>Shop receives</dt>
                        <dd>
                          <Money cents={preview.shopPayoutCents} />
                        </dd>
                        <dt>You receive</dt>
                        <dd>
                          <Money cents={preview.managerPayoutCents} />
                        </dd>
                        <dt>Printy fee</dt>
                        <dd>
                          <Money cents={preview.platformFeeCents} /> {preview.feeWaived ? '(waived — your margin is above the floor)' : `(${preview.tier})`}
                        </dd>
                        <dt>Ready by</dt>
                        <dd>{shortDate(preview.readyBy)}</dd>
                      </dl>
                      <p className="muted small">Minimum markup for this job is <Money cents={preview.minimumMarkupCents} />.</p>
                    </div>
                  ) : null}
                </Card>

                {latest ? (
                  <Card title="Version history">
                    <ul className="stack-sm" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
                      {request.data.quotes.map((quote) => (
                        <li key={quote.id} className="row-between">
                          <span>
                            v{quote.version} · <Money cents={quote.client_total_cents} />
                          </span>
                          <span className="row">
                            <StageBadge stage={quote.status === 'sent' ? 'ready_to_start' : quote.status} label={quote.status} />
                            <span className="muted small">expires {shortDate(quote.expires_at)}</span>
                          </span>
                        </li>
                      ))}
                    </ul>
                    <p className="muted small" style={{ marginTop: '0.7rem' }}>
                      Sending a new version supersedes the old one. A customer can only accept the current version.
                    </p>
                  </Card>
                ) : null}
              </div>

              <div className="stack">
                <Card title="Job details">
                  <dl className="kv">
                    <dt>Product</dt>
                    <dd>{request.data.product}</dd>
                    <dt>Quantity</dt>
                    <dd>{request.data.quantity}</dd>
                    <dt>Paper</dt>
                    <dd>
                      {request.data.spec.paperCode} · {request.data.spec.gsm}gm · {request.data.spec.sides} side(s)
                    </dd>
                    <dt>Finishing</dt>
                    <dd>{request.data.spec.finishing?.join(', ') || 'None'}</dd>
                    <dt>Speed</dt>
                    <dd>{request.data.spec.speed}</dd>
                    <dt>Deliver to</dt>
                    <dd>{request.data.delivery_location}</dd>
                    <dt>Wanted by</dt>
                    <dd>{request.data.target_date ? shortDate(request.data.target_date) : 'Not specified'}</dd>
                  </dl>
                  {request.data.notes ? <p className="muted small">{request.data.notes}</p> : null}
                </Card>
                {request.data.customer.is_origin_client ? (
                  <Card title="Your client">
                    <p className="muted small">
                      You brought this customer to Printy, so the full relationship stays with you: direct contact, repeat
                      work and the commission on every order.
                    </p>
                  </Card>
                ) : null}
              </div>
            </div>
          </>
        ) : null}
      </DataState>
    </div>
  );
}

interface ManagerOrder extends OrderView {
  terms: null | { total_cents: number; shop_payout_cents: number; manager_payout_cents: number; platform_fee_cents: number; hash: string };
}

export function ManagerOrderPage(): JSX.Element {
  const { id } = useParams<{ id: string }>();
  const order = useApi<ManagerOrder>(id ? `/manager/orders/${id}` : null);
  const printers = useApi<EligiblePrinter[]>(order.data ? `/manager/printers?requestId=${order.data.id}` : null);
  const artwork = useApi<Array<{ id: string; filename: string; status: string; review_note: string | null }>>(
    id ? `/manager/orders/${id}/artwork` : null,
  );
  const [printerId, setPrinterId] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [handover, setHandover] = useState<string | null>(null);

  const refresh = () => {
    order.reload();
    artwork.reload();
  };

  const run = async (label: string, fn: () => Promise<unknown>, message?: string) => {
    setBusy(label);
    setError(null);
    setInfo(null);
    try {
      await fn();
      if (message) setInfo(message);
      refresh();
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(null);
    }
  };

  const offer = () =>
    run('offer', () => api(`/manager/orders/${id}/offers`, { body: { printerId } }), 'Offer sent to the shop. They have 12 hours to accept.');

  const action = (name: string, reason?: string) =>
    run(name, async () => {
      const result = await api<{ handover_code: string | null }>(`/manager/orders/${id}/actions`, {
        body: { action: name, expectedRevision: order.data?.revision ?? 0, reason },
      });
      if (result.handover_code) setHandover(result.handover_code);
    });

  const review = (fileId: string, decision: 'approve' | 'changes' | 'reject') =>
    run(
      `review-${decision}`,
      () => api(`/manager/artwork/${fileId}/review`, { body: { decision, note: note || undefined } }),
      decision === 'approve' ? 'Artwork approved — production can start.' : 'The customer has been asked for changes.',
    );

  return (
    <div className="container stack">
      <DataState state={order}>
        {order.data ? (
          <>
            <PageTitle
              title={order.data.reference}
              subtitle={`${order.data.spec.quantity} × ${order.data.spec.productCode.replace(/-/g, ' ')} · ${order.data.status_message}`}
              actions={<StageBadge stage={order.data.stage} label={order.data.stage_label} />}
            />
            <div className="split">
              <div className="stack">
                {order.data.stage === 'ready_to_start' ? (
                  <Card title="Assign a shop">
                    <p className="muted">Payment is verified and artwork is approved. Choose the shop that will produce this job.</p>
                    <Field label="Printer">
                      <select value={printerId} onChange={(event) => setPrinterId(event.target.value)}>
                        <option value="">Choose a shop</option>
                        {printers.data?.map((printer) => (
                          <option key={printer.printerId} value={printer.printerId}>
                            {printer.shopName} · {printer.leadDays} days
                          </option>
                        ))}
                      </select>
                    </Field>
                    <div className="row" style={{ marginTop: '0.7rem' }}>
                      <Button onClick={() => void offer()} loading={busy === 'offer'} disabled={!printerId}>
                        Offer this job
                      </Button>
                    </div>
                  </Card>
                ) : null}

                {order.data.artwork_detail ? (
                  <Card title="Artwork review">
                    <div className="row-between">
                      <span>{order.data.artwork_detail.filename}</span>
                      <StageBadge stage={order.data.artwork.status === 'approved' ? 'completed' : order.data.artwork.status} label={order.data.artwork.status.replace(/_/g, ' ')} />
                    </div>
                    <div className="row" style={{ marginTop: '0.6rem' }}>
                      <a className="btn btn-secondary btn-sm" href={`/api/files/${order.data.artwork_detail.id}/download`} target="_blank" rel="noreferrer">
                        Open file
                      </a>
                    </div>
                    {order.data.artwork.status !== 'approved' ? (
                      <>
                        <Field label="Note to customer (required when asking for changes)">
                          <textarea value={note} onChange={(event) => setNote(event.target.value)} maxLength={1000} />
                        </Field>
                        <div className="row" style={{ marginTop: '0.6rem' }}>
                          <Button onClick={() => void review(order.data?.artwork_detail?.id ?? '', 'approve')} loading={busy === 'review-approve'}>
                            Approve
                          </Button>
                          <Button variant="secondary" onClick={() => void review(order.data?.artwork_detail?.id ?? '', 'changes')} loading={busy === 'review-changes'}>
                            Request changes
                          </Button>
                          <Button variant="danger" onClick={() => void review(order.data?.artwork_detail?.id ?? '', 'reject')} loading={busy === 'review-reject'}>
                            Reject
                          </Button>
                        </div>
                      </>
                    ) : null}
                    {artwork.data && artwork.data.length > 1 ? (
                      <ul className="stack-sm" style={{ listStyle: 'none', padding: 0, marginTop: '0.8rem' }}>
                        {artwork.data.map((file) => (
                          <li key={file.id} className="row-between">
                            <a href={`/api/files/${file.id}/download`}>{file.filename}</a>
                            <span className="muted small">{file.status}</span>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </Card>
                ) : null}

                <Card title="Order actions">
                  <div className="row">
                    {order.data.allowed_actions.includes('quality_passed') ? (
                      <Button onClick={() => void action('quality_passed')} loading={busy === 'quality_passed'}>
                        Quality passed
                      </Button>
                    ) : null}
                    {order.data.allowed_actions.includes('quality_failed') ? (
                      <Button variant="secondary" onClick={() => void action('quality_failed', 'Rework required')} loading={busy === 'quality_failed'}>
                        Send back for rework
                      </Button>
                    ) : null}
                    {order.data.allowed_actions.includes('dispatch') ? (
                      <Button onClick={() => void action('dispatch')} loading={busy === 'dispatch'}>
                        Mark dispatched
                      </Button>
                    ) : null}
                    {order.data.allowed_actions.includes('artwork_waived') ? (
                      <Button variant="secondary" onClick={() => void action('artwork_waived', 'Waived by manager')}>
                        Waive artwork
                      </Button>
                    ) : null}
                  </div>
                  {order.data.allowed_actions.length === 0 ? (
                    <p className="muted small">No action is yours to take at this stage. The customer or the shop has the next step.</p>
                  ) : null}
                  {handover ? (
                    <Note tone="warn">
                      Delivery code for the parcel: <strong className="mono">{handover}</strong>. Write it on the package; the
                      customer needs it to confirm receipt.
                    </Note>
                  ) : null}
                  <ErrorNote error={error} />
                  {info ? <Note tone="info">{info}</Note> : null}
                </Card>

                <Card title="Conversation">
                  <MessageBox orderId={order.data.id} onSent={refresh} />
                </Card>
              </div>

              <div className="stack">
                <Card title="Money on this order">
                  <dl className="kv">
                    <dt>Customer paid</dt>
                    <dd>
                      <Money cents={order.data.total_cents} />
                    </dd>
                    {order.data.terms ? (
                      <>
                        <dt>Shop receives</dt>
                        <dd>
                          <Money cents={order.data.terms.shop_payout_cents} />
                        </dd>
                        <dt>You receive</dt>
                        <dd>
                          <Money cents={order.data.terms.manager_payout_cents} />
                        </dd>
                        <dt>Printy fee</dt>
                        <dd>
                          <Money cents={order.data.terms.platform_fee_cents} />
                        </dd>
                      </>
                    ) : null}
                  </dl>
                  {order.data.terms ? (
                    <p className="muted small mono" style={{ marginTop: '0.6rem', wordBreak: 'break-all' }}>
                      Terms hash {order.data.terms.hash.slice(0, 16)}… — the price cannot change after acceptance.
                    </p>
                  ) : null}
                </Card>
                <Card title="History">
                  <Timeline events={order.data.events} />
                </Card>
              </div>
            </div>
          </>
        ) : null}
      </DataState>
    </div>
  );
}

function MessageBox({ orderId, onSent }: { orderId: string; onSent: () => void }): JSX.Element {
  const messages = useApi<Array<{ id: string; author_role: string; body: string; created_at: string }>>(`/messages?orderId=${orderId}`);
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      await api('/messages', { body: { orderId, body } });
      setBody('');
      messages.reload();
      onSent();
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {messages.data && messages.data.length === 0 ? <Empty title="No messages yet" /> : null}
      <ul className="stack-sm" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {messages.data?.map((message) => (
          <li key={message.id}>
            <p className="small" style={{ margin: 0 }}>
              <strong>{message.author_role}</strong> <span className="muted">{dateTime(message.created_at)}</span>
            </p>
            <p style={{ margin: 0 }}>{message.body}</p>
          </li>
        ))}
      </ul>
      <form
        className="stack-sm"
        style={{ marginTop: '0.8rem' }}
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <textarea value={body} onChange={(event) => setBody(event.target.value)} placeholder="Reply to the customer" maxLength={4000} />
        <ErrorNote error={error} />
        <Button type="submit" variant="secondary" loading={busy}>
          Send message
        </Button>
      </form>
    </>
  );
}

interface Earnings {
  totals: { earned_cents: number; paid_cents: number; due_cents: number };
  rows: Array<{ order_id: string; reference: string; stage: string; manager_payout_cents: number; payout_status: string | null; payout_amount_cents: number | null }>;
}

export function ManagerEarningsPage(): JSX.Element {
  const earnings = useApi<Earnings>('/manager/earnings');
  return (
    <div className="container stack">
      <PageTitle title="Earnings" subtitle="Commission is fixed when the customer accepts a quote. Payouts release after delivery." />
      <DataState state={earnings}>
        {earnings.data ? (
          <>
            <div className="grid-3">
              <div className="stat">
                <p className="stat-label">Earned</p>
                <p className="stat-value">
                  <Money cents={earnings.data.totals.earned_cents} />
                </p>
              </div>
              <div className="stat">
                <p className="stat-label">Paid</p>
                <p className="stat-value">
                  <Money cents={earnings.data.totals.paid_cents} />
                </p>
              </div>
              <div className="stat">
                <p className="stat-label">Due</p>
                <p className="stat-value">
                  <Money cents={earnings.data.totals.due_cents} />
                </p>
              </div>
            </div>
            <Card title="Orders">
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Order</th>
                      <th>Stage</th>
                      <th>Commission</th>
                      <th>Payout</th>
                    </tr>
                  </thead>
                  <tbody>
                    {earnings.data.rows.length === 0 ? (
                      <tr>
                        <td colSpan={4}>
                          <Empty title="No orders yet" />
                        </td>
                      </tr>
                    ) : null}
                    {earnings.data.rows.map((row) => (
                      <tr key={row.order_id}>
                        <td>
                          <Link to={`/app/manager/orders/${row.order_id}`}>{row.reference}</Link>
                        </td>
                        <td>
                          <StageBadge stage={row.stage} />
                        </td>
                        <td>
                          <Money cents={row.manager_payout_cents} />
                        </td>
                        <td>{row.payout_status ? `${row.payout_status} · ${(row.payout_amount_cents ?? 0) / 100}` : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          </>
        ) : null}
      </DataState>
    </div>
  );
}
