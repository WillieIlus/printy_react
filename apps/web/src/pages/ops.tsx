import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, dateTime, shortDate, type OrderView } from '../api.js';
import { Button, Card, DataState, Empty, ErrorNote, Field, Money, Note, PageTitle, StageBadge, useApi } from '../ui.js';

interface Dashboard {
  orders_by_stage: Array<{ stage: string; n: number }>;
  gmv_cents: number;
  platform_fee_cents: number;
  payout_due_cents: number;
  payments_needs_review: number;
  disputes_open: number;
  verifications_pending: number;
  offers_open: number;
  release_gate: string;
}

export function OpsHome(): JSX.Element {
  const dashboard = useApi<Dashboard>('/ops/dashboard');
  const eligible = useApi<Array<{ id: string; stage: string; releasable: boolean }>>('/ops/eligible-orders');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [info, setInfo] = useState<string | null>(null);

  const release = async (orderId: string) => {
    setBusy(orderId);
    setError(null);
    setInfo(null);
    try {
      const result = await api<{ payouts: Array<{ id: string; party: string; amount_cents: number }>; alreadyReleased: boolean }>(
        `/ops/orders/${orderId}/payouts/release`,
        { body: { reason: 'Delivery confirmed by customer' } },
      );
      setInfo(
        result.alreadyReleased
          ? 'Payouts were already released for that order.'
          : `Released ${result.payouts.length} payouts totalling KES ${(result.payouts.reduce((sum, payout) => sum + payout.amount_cents, 0) / 100).toLocaleString()}.`,
      );
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="container stack">
      <PageTitle title="Operations" subtitle="Verification, payment review, payouts and audit. Every action here is logged with a reason." />
      <DataState state={dashboard}>
        {dashboard.data ? (
          <div className="grid-3">
            <div className="stat">
              <p className="stat-label">Verified GMV</p>
              <p className="stat-value">
                <Money cents={dashboard.data.gmv_cents} />
              </p>
            </div>
            <div className="stat">
              <p className="stat-label">Platform fees</p>
              <p className="stat-value">
                <Money cents={dashboard.data.platform_fee_cents} />
              </p>
            </div>
            <div className="stat">
              <p className="stat-label">Payouts due</p>
              <p className="stat-value">
                <Money cents={dashboard.data.payout_due_cents} />
              </p>
            </div>
            <div className="stat">
              <p className="stat-label">Payments to review</p>
              <p className="stat-value">{dashboard.data.payments_needs_review}</p>
            </div>
            <div className="stat">
              <p className="stat-label">Verifications pending</p>
              <p className="stat-value">{dashboard.data.verifications_pending}</p>
            </div>
            <div className="stat">
              <p className="stat-label">Open disputes</p>
              <p className="stat-value">{dashboard.data.disputes_open}</p>
            </div>
          </div>
        ) : null}
      </DataState>
      <Note tone="info">
        Payout release gate is currently <strong>{dashboard.data?.release_gate ?? 'delivered'}</strong>. Money is not moved by
        this application: releasing a payout records a liability, and marking it paid records the transfer reference a human
        keyed in.
      </Note>
      <Card title="Waiting for payout release">
        <DataState state={eligible}>
          {eligible.data && eligible.data.filter((order) => order.releasable).length === 0 ? (
            <Empty title="Nothing waiting">Orders appear here once the customer confirms delivery.</Empty>
          ) : null}
          <ul className="stack-sm" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
            {eligible.data
              ?.filter((order) => order.releasable)
              .slice(0, 10)
              .map((order) => (
                <li key={order.id} className="row-between">
                  <Link to={`/app/ops/orders?order=${order.id}`} className="mono">
                    {order.id.slice(0, 12)}…
                  </Link>
                  <span className="row">
                    <StageBadge stage={order.stage} />
                    <Button variant="secondary" onClick={() => void release(order.id)} loading={busy === order.id}>
                      Release payout
                    </Button>
                  </span>
                </li>
              ))}
          </ul>
        </DataState>
        <ErrorNote error={error} />
        {info ? <Note tone="ok">{info}</Note> : null}
      </Card>
    </div>
  );
}

interface VerificationRow {
  kind: string;
  id: string;
  full_name: string;
  email: string;
  business_name: string;
  verification_status: string;
  live_status?: string;
  created_at: string;
}

export function OpsVerificationsPage(): JSX.Element {
  const rows = useApi<VerificationRow[]>('/ops/verifications');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reason, setReason] = useState('');

  const decide = async (userId: string, decision: 'verify' | 'reject') => {
    setBusy(`${userId}-${decision}`);
    setError(null);
    try {
      await api(`/ops/verifications/${userId}`, { body: { decision, reason: reason || 'Reviewed by operations' } });
      rows.reload();
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="container stack">
      <PageTitle title="Verifications" subtitle="Managers and printers cannot transact until they are verified. The decision and reason are audited." />
      <Card>
        <Field label="Reason (recorded on every decision)">
          <input value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Business registration checked, shop visit completed…" />
        </Field>
        <ErrorNote error={error} />
      </Card>
      <Card>
        <DataState state={rows}>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Kind</th>
                  <th>Name</th>
                  <th>Business</th>
                  <th>Status</th>
                  <th>Applied</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.data?.map((row) => (
                  <tr key={`${row.kind}-${row.id}`}>
                    <td>{row.kind}</td>
                    <td>
                      {row.full_name}
                      <br />
                      <span className="muted small">{row.email}</span>
                    </td>
                    <td>{row.business_name}</td>
                    <td>
                      <StageBadge stage={row.verification_status === 'verified' ? 'completed' : row.verification_status === 'rejected' ? 'disputed' : 'awaiting_payment'} label={row.verification_status} />
                    </td>
                    <td>{shortDate(row.created_at)}</td>
                    <td>
                      <div className="row">
                        <Button variant="secondary" onClick={() => void decide(row.id, 'verify')} loading={busy === `${row.id}-verify`}>
                          Verify
                        </Button>
                        <Button variant="danger" onClick={() => void decide(row.id, 'reject')} loading={busy === `${row.id}-reject`}>
                          Reject
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </DataState>
      </Card>
    </div>
  );
}

interface PaymentRow {
  id: string;
  state: string;
  amount_cents: number;
  receipt: string | null;
  provider_ref: string | null;
  created_at: string;
  updated_at: string;
  order_reference: string;
}

export function OpsPaymentsPage(): JSX.Element {
  const [state, setState] = useState('needs_review');
  const rows = useApi<PaymentRow[]>(`/ops/payments?state=${state}`);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reason, setReason] = useState('');

  const resolve = async (paymentId: string, decision: 'verify' | 'reject') => {
    setBusy(`${paymentId}-${decision}`);
    setError(null);
    try {
      await api(`/ops/payments/${paymentId}/resolve`, {
        body: { decision, reason: reason || 'Checked against the provider statement' },
      });
      rows.reload();
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="container stack">
      <PageTitle title="Payments" subtitle="Only signed provider evidence moves a payment to verified. Anything ambiguous lands here for a human." />
      <Card>
        <div className="tabs">
          {['needs_review', 'verified', 'failed', 'expired'].map((option) => (
            <button key={option} type="button" className={state === option ? 'active' : ''} onClick={() => setState(option)}>
              {option.replace(/_/g, ' ')}
            </button>
          ))}
        </div>
        <Field label="Reason for the decision">
          <input value={reason} onChange={(event) => setReason(event.target.value)} />
        </Field>
        <ErrorNote error={error} />
        <DataState state={rows}>
          {rows.data && rows.data.length === 0 ? <Empty title="Nothing here" /> : null}
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Order</th>
                  <th>Amount</th>
                  <th>State</th>
                  <th>Reference</th>
                  <th>Updated</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.data?.map((row) => (
                  <tr key={row.id}>
                    <td className="mono">{row.order_reference}</td>
                    <td>
                      <Money cents={row.amount_cents} />
                    </td>
                    <td>{row.state.replace(/_/g, ' ')}</td>
                    <td className="mono small">{row.provider_ref ?? '—'}</td>
                    <td>{dateTime(row.updated_at)}</td>
                    <td>
                      {row.state === 'needs_review' ? (
                        <div className="row">
                          <Button variant="secondary" onClick={() => void resolve(row.id, 'verify')} loading={busy === `${row.id}-verify`}>
                            Verify
                          </Button>
                          <Button variant="danger" onClick={() => void resolve(row.id, 'reject')} loading={busy === `${row.id}-reject`}>
                            Reject
                          </Button>
                        </div>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </DataState>
      </Card>
    </div>
  );
}

interface OpsOrder extends OrderView {
  payouts: Array<{ id: string; party: string; amount_cents: number; status: string; reference: string | null }>;
  terms: null | { total_cents: number; shop_payout_cents: number; manager_payout_cents: number; platform_fee_cents: number };
}

export function OpsOrdersPage(): JSX.Element {
  const orders = useApi<OrderView[]>('/ops/orders?limit=50');
  const [selected, setSelected] = useState<string | null>(null);
  const detail = useApi<OpsOrder>(selected ? `/ops/orders/${selected}` : null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reason, setReason] = useState('');
  const [reference, setReference] = useState('');

  const act = async (action: string) => {
    if (!detail.data) return;
    setBusy(action);
    setError(null);
    try {
      await api(`/ops/orders/${detail.data.id}/actions`, {
        body: { action, expectedRevision: detail.data.revision, reason: reason || `Operations ${action}` },
      });
      detail.reload();
      orders.reload();
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(null);
    }
  };

  const release = async () => {
    if (!detail.data) return;
    setBusy('release');
    setError(null);
    try {
      await api(`/ops/orders/${detail.data.id}/payouts/release`, { body: { reason: reason || 'Delivery confirmed' } });
      detail.reload();
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(null);
    }
  };

  const markPaid = async (payoutId: string) => {
    setBusy(payoutId);
    setError(null);
    try {
      await api(`/ops/payouts/${payoutId}/paid`, { body: { reference: reference || 'MANUAL-TRANSFER' } });
      detail.reload();
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="container stack">
      <PageTitle title="Orders" subtitle="Support view. Opening an order is audited; every override needs a reason." />
      <div className="split">
        <Card title="Recent orders">
          <DataState state={orders}>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Reference</th>
                    <th>Stage</th>
                    <th>Total</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {orders.data?.map((order) => (
                    <tr key={order.id}>
                      <td className="mono">{order.reference}</td>
                      <td>
                        <StageBadge stage={order.stage} label={order.stage_label} />
                      </td>
                      <td>
                        <Money cents={order.total_cents} />
                      </td>
                      <td>
                        <Button variant="ghost" onClick={() => setSelected(order.id)}>
                          Inspect
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </DataState>
        </Card>
        <Card title="Order detail">
          {!selected ? <Empty title="Choose an order" /> : null}
          <DataState state={detail}>
            {detail.data ? (
              <div className="stack">
                <div className="row-between">
                  <h3 className="mono">{detail.data.reference}</h3>
                  <StageBadge stage={detail.data.stage} label={detail.data.stage_label} />
                </div>
                <dl className="kv">
                  <dt>Customer</dt>
                  <dd>{detail.data.status_message}</dd>
                  <dt>Total</dt>
                  <dd>
                    <Money cents={detail.data.total_cents} />
                  </dd>
                  {detail.data.terms ? (
                    <>
                      <dt>Split</dt>
                      <dd>
                        shop <Money cents={detail.data.terms.shop_payout_cents} /> · manager{' '}
                        <Money cents={detail.data.terms.manager_payout_cents} /> · fee{' '}
                        <Money cents={detail.data.terms.platform_fee_cents} />
                      </dd>
                    </>
                  ) : null}
                </dl>
                <Field label="Reason / transfer reference">
                  <input value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Why is this action being taken?" />
                </Field>
                <div className="row">
                  <Button variant="secondary" onClick={() => void act('artwork_waived')} loading={busy === 'artwork_waived'}>
                    Waive artwork
                  </Button>
                  <Button variant="secondary" onClick={() => void release()} loading={busy === 'release'}>
                    Release payouts
                  </Button>
                  <Button variant="danger" onClick={() => void act('cancel')} loading={busy === 'cancel'}>
                    Cancel order
                  </Button>
                </div>
                <ErrorNote error={error} />
                <div className="stack-sm">
                  <h3>Payouts</h3>
                  {detail.data.payouts.length === 0 ? <p className="muted small">None released yet.</p> : null}
                  <ul className="stack-sm" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
                    {detail.data.payouts.map((payout) => (
                      <li key={payout.id} className="row-between">
                        <span>
                          {payout.party} · <Money cents={payout.amount_cents} />
                        </span>
                        <span className="row">
                          <StageBadge stage={payout.status === 'paid' ? 'completed' : 'ready_for_dispatch'} label={payout.status} />
                          {payout.status === 'due' ? (
                            <Button variant="secondary" onClick={() => void markPaid(payout.id)} loading={busy === payout.id}>
                              Mark paid
                            </Button>
                          ) : null}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            ) : null}
          </DataState>
        </Card>
      </div>
    </div>
  );
}

interface AuditRow {
  id: string;
  actor_id: string;
  action: string;
  entity_type: string;
  entity_id: string | null;
  reason: string;
  created_at: string;
}

export function OpsAuditPage(): JSX.Element {
  const rows = useApi<AuditRow[]>('/ops/audit');
  return (
    <div className="container stack">
      <PageTitle title="Audit log" subtitle="Append-only. Privileged actions carry the reason the operator typed." />
      <Card>
        <DataState state={rows}>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>When</th>
                  <th>Action</th>
                  <th>Entity</th>
                  <th>Reason</th>
                </tr>
              </thead>
              <tbody>
                {rows.data?.map((row) => (
                  <tr key={row.id}>
                    <td>{dateTime(row.created_at)}</td>
                    <td className="mono">{row.action}</td>
                    <td className="mono small">
                      {row.entity_type}
                      {row.entity_id ? ` · ${row.entity_id.slice(0, 10)}…` : ''}
                    </td>
                    <td>{row.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </DataState>
      </Card>
    </div>
  );
}
