import { useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, dateTime, shortDate, type NotificationView, type OrderView, type RequestSummary } from '../api.js';
import { useSession } from '../session.js';
import { Button, Card, DataState, Empty, ErrorNote, Field, Money, Note, PageTitle, StageBadge, Timeline, useApi } from '../ui.js';

interface Catalogue {
  products: Array<{ code: string; label: string; detail: string }>;
  papers: Array<{ code: string; label: string }>;
  gsm: number[];
  finishing: Array<{ code: string; label: string }>;
  speeds: Array<{ code: string; label: string }>;
}
interface ManagerOption {
  id: string;
  name: string;
  business_name: string;
  verified: boolean;
}

export function CustomerHome(): JSX.Element {
  const requests = useApi<RequestSummary[]>('/customer/requests');
  const notifications = useApi<NotificationView[]>('/customer/notifications');

  return (
    <div className="container stack">
      <PageTitle
        title="Your print jobs"
        subtitle="Every job has one manager who owns it and one quote version that is legally the price."
        actions={
          <Link className="btn btn-primary" to="/new-request">
            New request
          </Link>
        }
      />
      <div className="split">
        <div className="stack">
          <DataState state={requests}>
            {requests.data && requests.data.length === 0 ? (
              <Empty title="No requests yet">
                <Link to="/new-request">Describe your first print job</Link> and a manager will price it.
              </Empty>
            ) : null}
            {requests.data?.map((request) => (
              <Card key={request.id}>
                <div className="row-between">
                  <div>
                    <h3>
                      {request.quantity} × {String(request.product ?? '').replace(/-/g, ' ')}
                    </h3>
                    <p className="muted small">
                      {request.reference} · opened {shortDate(request.created_at)}
                    </p>
                  </div>
                  <div style={{ textAlign: 'right' }} className="stack-sm">
                    <StageBadge stage={request.order?.stage ?? request.status} label={(request.order?.stage ?? request.status).replace(/_/g, ' ')} />
                    {request.quote ? (
                      <span className="price-sm">
                        <Money cents={request.quote.total_cents} />
                      </span>
                    ) : (
                      <span className="muted small">Pricing in progress</span>
                    )}
                  </div>
                </div>
                <div className="row" style={{ marginTop: '0.8rem' }}>
                  <Link className="btn btn-secondary btn-sm" to={`/app/customer/requests/${request.id}`}>
                    View request
                  </Link>
                  {request.order ? (
                    <Link className="btn btn-primary btn-sm" to={`/app/customer/orders/${request.order.id}`}>
                      Open order
                    </Link>
                  ) : null}
                </div>
              </Card>
            ))}
          </DataState>
        </div>
        <Card title="Updates">
          <DataState state={notifications}>
            {notifications.data && notifications.data.length === 0 ? <Empty title="Nothing yet" /> : null}
            <ul className="stack-sm" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
              {notifications.data?.slice(0, 8).map((notification) => (
                <li key={notification.id}>
                  <p style={{ margin: 0, fontWeight: 600 }}>{notification.title}</p>
                  <p className="muted small" style={{ margin: 0 }}>
                    {notification.body}
                  </p>
                  <p className="muted small">{dateTime(notification.created_at)}</p>
                </li>
              ))}
            </ul>
          </DataState>
        </Card>
      </div>
    </div>
  );
}

export function NewRequestPage(): JSX.Element {
  const navigate = useNavigate();
  const catalogue = useApi<Catalogue>('/public/catalogue');
  const managers = useApi<ManagerOption[]>('/customer/managers');
  const [spec, setSpec] = useState({
    productCode: 'flyers-a5',
    paperCode: 'gloss',
    gsm: 130,
    sides: 2,
    quantity: 500,
    finishing: [] as string[],
    speed: 'standard' as 'standard' | 'faster' | 'fastest',
  });
  const [deliveryLocation, setDeliveryLocation] = useState('');
  const [notes, setNotes] = useState('');
  const [managerId, setManagerId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const idempotencyKey = useRef(`req-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const created = await api<{ id: string }>('/customer/requests', {
        body: {
          spec,
          deliveryLocation,
          notes: notes || undefined,
          managerId: managerId || undefined,
          idempotencyKey: idempotencyKey.current,
        },
      });
      navigate(`/app/customer/requests/${created.id}`);
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="container-narrow stack">
      <PageTitle title="New print request" subtitle="Describe the job. Your manager turns it into a quote — you are never guessing a price." />
      <Card>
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
                    required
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
                <Field label="Speed">
                  <select value={spec.speed} onChange={(event) => setSpec({ ...spec, speed: event.target.value as typeof spec.speed })}>
                    {catalogue.data.speeds.map((speed) => (
                      <option key={speed.code} value={speed.code}>
                        {speed.label}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
              <fieldset style={{ border: 'none', padding: 0, margin: 0 }} className="stack-sm">
                <legend className="field-label">Finishing</legend>
                <div className="row">
                  {catalogue.data.finishing.map((finishing) => (
                    <label key={finishing.code} className="chip">
                      <input
                        type="checkbox"
                        style={{ width: 'auto' }}
                        checked={spec.finishing.includes(finishing.code)}
                        onChange={() =>
                          setSpec({
                            ...spec,
                            finishing: spec.finishing.includes(finishing.code)
                              ? spec.finishing.filter((code) => code !== finishing.code)
                              : [...spec.finishing, finishing.code],
                          })
                        }
                      />
                      {finishing.label}
                    </label>
                  ))}
                </div>
              </fieldset>
              <Field label="Delivery location">
                <input
                  required
                  minLength={3}
                  placeholder="Estate, street or building"
                  value={deliveryLocation}
                  onChange={(event) => setDeliveryLocation(event.target.value)}
                />
              </Field>
              <Field label="Manager" hint="Leave blank and Printy assigns the manager with the lightest workload.">
                <select value={managerId} onChange={(event) => setManagerId(event.target.value)}>
                  <option value="">Assign automatically</option>
                  {(managers.data ?? []).map((manager) => (
                    <option key={manager.id} value={manager.id}>
                      {manager.business_name} ({manager.name})
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Anything else we should know?" hint="Artwork notes, deadline, delivery constraints.">
                <textarea value={notes} onChange={(event) => setNotes(event.target.value)} maxLength={2000} />
              </Field>
              <ErrorNote error={error} />
              <Button type="submit" loading={busy}>
                Send to my manager
              </Button>
              <p className="muted small">You will only be charged after you accept a specific quote version.</p>
            </form>
          ) : null}
        </DataState>
      </Card>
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
  created_at: string;
  quotes: Array<{ id: string; version: number; status: string; client_total_cents: number; expires_at: string; public_token: string }>;
  order: { id: string; reference: string; stage: string } | null;
  messages: Array<{ id: string; author_role: string; body: string; created_at: string }>;
}

export function CustomerRequestPage(): JSX.Element {
  const { id } = useParams<{ id: string }>();
  const request = useApi<RequestDetail>(id ? `/customer/requests/${id}` : null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState('');

  const act = async (label: string, path: string, body: unknown) => {
    setBusy(label);
    setError(null);
    try {
      await api(path, { body });
      request.reload();
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(null);
    }
  };

  const latest = useMemo(() => request.data?.quotes?.[0], [request.data]);

  return (
    <div className="container stack">
      <DataState state={request}>
        {request.data ? (
          <>
            <PageTitle
              title={`${request.data.quantity} × ${request.data.product.replace(/-/g, ' ')}`}
              subtitle={`${request.data.reference} · opened ${shortDate(request.data.created_at)}`}
              actions={<StageBadge stage={request.data.order?.stage ?? request.data.status} label={request.data.status} />}
            />
            <div className="split">
              <div className="stack">
                {latest ? (
                  <Card
                    title={`Quote v${latest.version}`}
                    actions={<StageBadge stage={latest.status === 'sent' ? 'ready_to_start' : latest.status} label={latest.status} />}
                  >
                    <p className="price">
                      <Money cents={latest.client_total_cents} />
                    </p>
                    <p className="muted small">Expires {shortDate(latest.expires_at)}</p>
                    <div className="row" style={{ marginTop: '0.9rem' }}>
                      <a className="btn btn-secondary btn-sm" href={`/q/${latest.public_token}`} target="_blank" rel="noreferrer">
                        Open shareable quote
                      </a>
                      {latest.status === 'sent' && !request.data.order ? (
                        <>
                          <Button
                            loading={busy === 'accept'}
                            onClick={() => void act('accept', `/customer/quotes/${latest.id}/accept`, { expectedVersion: latest.version })}
                          >
                            Accept
                          </Button>
                          <Button
                            variant="secondary"
                            loading={busy === 'decline'}
                            onClick={() => void act('decline', `/customer/quotes/${latest.id}/decline`, {})}
                          >
                            Decline
                          </Button>
                        </>
                      ) : null}
                    </div>
                    {request.data.order ? (
                      <Note tone="ok">
                        Accepted. <Link to={`/app/customer/orders/${request.data.order.id}`}>Open the order</Link> to pay and
                        upload artwork.
                      </Note>
                    ) : null}
                  </Card>
                ) : (
                  <Card title="Waiting on your manager">
                    <p className="muted">Your manager is pricing this job. You will see the quote versions here.</p>
                  </Card>
                )}

                <Card title="Ask for a change">
                  <form
                    className="stack"
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (!latest) return;
                      void act('change', `/customer/quotes/${latest.id}/ask-change`, { note }).then(() => setNote(''));
                    }}
                  >
                    <Field label="What should change?">
                      <textarea value={note} onChange={(event) => setNote(event.target.value)} minLength={3} required />
                    </Field>
                    <Button type="submit" variant="secondary" disabled={!latest} loading={busy === 'change'}>
                      Send to manager
                    </Button>
                  </form>
                </Card>

                <ErrorNote error={error} />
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
                  </dl>
                  {request.data.notes ? <p className="muted small">{request.data.notes}</p> : null}
                </Card>
                <Card title="Messages">
                  {request.data.messages.length === 0 ? <Empty title="No messages yet" /> : null}
                  <ul className="stack-sm" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
                    {request.data.messages.map((message) => (
                      <li key={message.id}>
                        <p className="small" style={{ margin: 0 }}>
                          <strong>{message.author_role}</strong>{' '}
                          <span className="muted">{dateTime(message.created_at)}</span>
                        </p>
                        <p style={{ margin: 0 }}>{message.body}</p>
                      </li>
                    ))}
                  </ul>
                </Card>
              </div>
            </div>
          </>
        ) : null}
      </DataState>
    </div>
  );
}

interface PaymentView {
  payment: null | { id: string; amount_cents: number; state: string; receipt: string | null; verified_at: string | null };
}

export function CustomerOrderPage(): JSX.Element {
  const { id } = useParams<{ id: string }>();
  const order = useApi<OrderView>(id ? `/customer/orders/${id}` : null);
  const payment = useApi<PaymentView>(id ? `/customer/orders/${id}/payment` : null);
  const artwork = useApi<Array<{ id: string; filename: string; status: string; review_note: string | null }>>(
    id ? `/customer/orders/${id}/artwork` : null,
  );
  const { me } = useSession();
  const [phone, setPhone] = useState('');
  const [attempt, setAttempt] = useState<{ attemptId: string; message: string } | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [info, setInfo] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const refreshAll = () => {
    order.reload();
    payment.reload();
    artwork.reload();
  };

  const run = async (label: string, fn: () => Promise<unknown>, successMessage?: string) => {
    setBusy(label);
    setError(null);
    setInfo(null);
    try {
      await fn();
      if (successMessage) setInfo(successMessage);
      refreshAll();
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(null);
    }
  };

  const startPayment = () =>
    run(
      'pay',
      async () => {
        const result = await api<{ attemptId: string; message: string }>(`/customer/orders/${id}/payment/start`, {
          body: { phone },
        });
        setAttempt(result);
      },
      'A payment request was sent to your phone. Nothing is charged until it is confirmed.',
    );

  const simulate = (outcome: 'success' | 'failed' | 'wrong_amount') =>
    run(
      `sim-${outcome}`,
      () => api(`/dev/payments/${attempt?.attemptId}/simulate`, { body: { outcome } }),
      outcome === 'success' ? 'Simulated payment verified.' : `Simulated ${outcome.replace('_', ' ')}.`,
    );

  const action = (name: string, body: Record<string, unknown> = {}) =>
    run(name, () =>
      api(`/customer/orders/${id}/actions`, {
        body: { action: name, expectedRevision: order.data?.revision ?? 0, ...body },
      }),
    );

  const upload = () =>
    run('upload', async () => {
      const file = fileInput.current?.files?.[0];
      if (!file) throw new Error('Choose a file first');
      const form = new FormData();
      form.append('file', file);
      await api(`/customer/artwork?orderId=${id}`, { formData: form });
      if (fileInput.current) fileInput.current.value = '';
    }, 'Artwork uploaded. Your manager reviews it before production.');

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
                {order.data.stage === 'awaiting_payment' ? (
                  <Card title="Pay with M-Pesa">
                    <p className="muted">
                      Total <strong><Money cents={order.data.total_cents} /></strong>. Paying unlocks artwork approval and
                      production. The amount is fixed by the quote version you accepted.
                    </p>
                    <form
                      className="stack"
                      onSubmit={(event) => {
                        event.preventDefault();
                        void startPayment();
                      }}
                    >
                      <Field label="M-Pesa phone" hint="Safaricom number that will receive the payment prompt.">
                        <input value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="07xx xxx xxx" required />
                      </Field>
                      <Button type="submit" loading={busy === 'pay'}>
                        Send payment request
                      </Button>
                    </form>
                    {attempt ? (
                      <div className="stack-sm" style={{ marginTop: '1rem' }}>
                        <Note tone="info">{attempt.message}</Note>
                        {me?.payments_mode === 'simulator' ? (
                          <>
                            <p className="muted small">
                              This deployment uses a payment simulator. These buttons create a signed callback exactly as the
                              provider would; they never contact Safaricom.
                            </p>
                            <div className="row">
                              <Button variant="secondary" loading={busy === 'sim-success'} onClick={() => void simulate('success')}>
                                Simulate success
                              </Button>
                              <Button variant="secondary" loading={busy === 'sim-wrong_amount'} onClick={() => void simulate('wrong_amount')}>
                                Simulate wrong amount
                              </Button>
                              <Button variant="secondary" loading={busy === 'sim-failed'} onClick={() => void simulate('failed')}>
                                Simulate failure
                              </Button>
                            </div>
                          </>
                        ) : null}
                      </div>
                    ) : null}
                    {payment.data?.payment ? (
                      <p className="muted small">
                        Payment status: <strong>{payment.data.payment.state}</strong>
                        {payment.data.payment.receipt ? ` · receipt ${payment.data.payment.receipt}` : ''}
                      </p>
                    ) : null}
                  </Card>
                ) : null}

                {['awaiting_artwork', 'ready_to_start', 'assigned'].includes(order.data.stage) ? (
                  <Card title="Artwork">
                    <p className="muted">
                      Upload print-ready PDF, PNG or JPG up to 25 MB. We check the bytes, not the file name. Your manager
                      approves it before the shop starts.
                    </p>
                    <input ref={fileInput} type="file" accept=".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg" />
                    <div className="row" style={{ marginTop: '0.7rem' }}>
                      <Button variant="secondary" loading={busy === 'upload'} onClick={() => void upload()}>
                        Upload artwork
                      </Button>
                    </div>
                    {artwork.data && artwork.data.length > 0 ? (
                      <ul className="stack-sm" style={{ listStyle: 'none', padding: 0, marginTop: '0.9rem' }}>
                        {artwork.data.map((file) => (
                          <li key={file.id} className="row-between">
                            <span>{file.filename}</span>
                            <span className="row">
                              <StageBadge stage={file.status === 'approved' ? 'completed' : file.status} label={file.status.replace(/_/g, ' ')} />
                              <a className="btn btn-ghost btn-sm" href={`/api/files/${file.id}/download`}>
                                Download
                              </a>
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    {order.data.artwork_detail?.review_note ? (
                      <Note tone="warn">Manager note: {order.data.artwork_detail.review_note}</Note>
                    ) : null}
                  </Card>
                ) : null}

                {order.data.stage === 'dispatched' ? (
                  <Card title="Confirm delivery">
                    <p className="muted">
                      The shop wrote a delivery code on the parcel. Enter it to confirm you received the job — this releases
                      the shop and manager payouts.
                    </p>
                    <form
                      className="stack"
                      onSubmit={(event) => {
                        event.preventDefault();
                        void action('confirm_receipt', { handoverCode: code });
                      }}
                    >
                      <Field label="Delivery code">
                        <input value={code} onChange={(event) => setCode(event.target.value.toUpperCase())} required maxLength={12} />
                      </Field>
                      <Button type="submit" loading={busy === 'confirm_receipt'}>
                        Confirm receipt
                      </Button>
                    </form>
                  </Card>
                ) : null}

                {order.data.stage === 'delivered' || order.data.stage === 'completed' ? (
                  <Note tone="ok">
                    Delivered. Thank you — a receipt is available from the order summary, and the shop and manager are paid
                    from the amount you already paid.
                  </Note>
                ) : null}

                <ErrorNote error={error} />
                {info ? <Note tone="info">{info}</Note> : null}

                <div className="row">
                  {order.data.allowed_actions.includes('cancel') ? (
                    <Button variant="danger" onClick={() => void action('cancel', { reason: 'Customer cancelled' })} loading={busy === 'cancel'}>
                      Cancel order
                    </Button>
                  ) : null}
                  {['ready_to_start', 'assigned', 'in_production', 'finishing', 'quality_check', 'ready_for_dispatch', 'dispatched'].includes(
                    order.data.stage,
                  ) ? (
                    <Button
                      variant="secondary"
                      onClick={() => void action('raise_dispute', { reason: 'Customer raised an issue' })}
                      loading={busy === 'raise_dispute'}
                    >
                      Report a problem
                    </Button>
                  ) : null}
                </div>
              </div>

              <div className="stack">
                <Card title="Order">
                  <dl className="kv">
                    <dt>Total paid</dt>
                    <dd>
                      <Money cents={order.data.total_cents} />
                    </dd>
                    <dt>Stage</dt>
                    <dd>{order.data.stage_label}</dd>
                    <dt>Ready by</dt>
                    <dd>{shortDate(order.data.ready_by)}</dd>
                    <dt>Deliver to</dt>
                    <dd>{order.data.delivery_location}</dd>
                    <dt>Quote</dt>
                    <dd>v{order.data.quote.version}</dd>
                  </dl>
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
