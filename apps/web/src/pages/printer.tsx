import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, shortDate, type OrderView } from '../api.js';
import { Button, Card, DataState, Empty, ErrorNote, Field, Money, Note, PageTitle, StageBadge, Timeline, useApi } from '../ui.js';

interface Offer {
  id: string;
  order_id: string;
  status: string;
  payout_cents: number;
  expires_at: string;
  reference: string;
  ready_by: string | null;
  product_code: string;
  quantity: number;
  stage: string;
}

export function PrinterHome(): JSX.Element {
  const offers = useApi<Offer[]>('/printer/offers');
  const jobs = useApi<OrderView[]>('/printer/assignments');
  const profile = useApi<{
    profile: { shop_name: string; live_status: string; verification_status: string } | null;
    published_rate_card: unknown;
  }>('/printer/profile');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [info, setInfo] = useState<string | null>(null);

  const respond = async (id: string, decision: 'accept' | 'decline') => {
    setBusy(id);
    setError(null);
    setInfo(null);
    try {
      await api(`/printer/offers/${id}/respond`, { body: { decision } });
      setInfo(decision === 'accept' ? 'Job accepted. It is now in your production list.' : 'Offer declined.');
      offers.reload();
      jobs.reload();
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(null);
    }
  };

  const goLive = async () => {
    setBusy('live');
    setError(null);
    try {
      await api('/printer/go-live', { body: {} });
      profile.reload();
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(null);
    }
  };

  const pause = async () => {
    setBusy('pause');
    try {
      await api('/printer/pause', { body: {} });
      profile.reload();
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="container stack">
      <PageTitle
        title="Offers and production"
        subtitle="You never see the customer or the retail price. You see the job and what you are paid for it."
        actions={
          profile.data?.profile ? (
            <div className="row">
              <StageBadge stage={profile.data.profile.live_status === 'live' ? 'assigned' : 'cancelled'} label={profile.data.profile.live_status} />
              {profile.data.profile.live_status === 'live' ? (
                <Button variant="secondary" onClick={() => void pause()} loading={busy === 'pause'}>
                  Pause new work
                </Button>
              ) : (
                <Button onClick={() => void goLive()} loading={busy === 'live'}>
                  Go live
                </Button>
              )}
            </div>
          ) : null
        }
      />
      {profile.data?.profile?.verification_status !== 'verified' ? (
        <Note tone="warn">
          Your shop is not verified yet. Printy operations checks your details before any work is offered. You can prepare
          your rate card in the meantime.
        </Note>
      ) : null}
      <ErrorNote error={error} />
      {info ? <Note tone="ok">{info}</Note> : null}

      <div className="split">
        <Card title="Open offers">
          <DataState state={offers}>
            {offers.data && offers.data.filter((offer) => offer.status === 'offered').length === 0 ? (
              <Empty title="No open offers">When a manager assigns you a job it appears here with a 12 hour window.</Empty>
            ) : null}
            <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
              {offers.data
                ?.filter((offer) => offer.status === 'offered')
                .map((offer) => (
                  <li key={offer.id}>
                    <div className="row-between">
                      <div>
                        <h3>
                          {offer.quantity} × {String(offer.product_code).replace(/-/g, ' ')}
                        </h3>
                        <p className="muted small">
                          Offer expires {shortDate(offer.expires_at)} · ready by {shortDate(offer.ready_by)}
                        </p>
                      </div>
                      <span className="price-sm">
                        <Money cents={offer.payout_cents} />
                      </span>
                    </div>
                    <div className="row" style={{ marginTop: '0.6rem' }}>
                      <Button onClick={() => void respond(offer.id, 'accept')} loading={busy === offer.id}>
                        Accept
                      </Button>
                      <Button variant="secondary" onClick={() => void respond(offer.id, 'decline')} disabled={busy === offer.id}>
                        Decline
                      </Button>
                    </div>
                  </li>
                ))}
            </ul>
          </DataState>
        </Card>

        <Card title="In production">
          <DataState state={jobs}>
            {jobs.data && jobs.data.length === 0 ? <Empty title="Nothing in production" /> : null}
            <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
              {jobs.data?.map((job) => (
                <li key={job.id} className="row-between">
                  <div>
                    <Link to={`/app/printer/jobs/${job.id}`}>
                      <strong>{job.reference}</strong>
                    </Link>
                    <p className="muted small">
                      {job.spec.quantity} × {job.spec.productCode.replace(/-/g, ' ')} · ready {shortDate(job.ready_by)}
                    </p>
                  </div>
                  <StageBadge stage={job.stage} label={job.stage_label} />
                </li>
              ))}
            </ul>
          </DataState>
        </Card>
      </div>
    </div>
  );
}

export function PrinterJobPage(): JSX.Element {
  const { id } = useParams<{ id: string }>();
  const job = useApi<OrderView>(id ? `/printer/assignments/${id}` : null);
  const artwork = useApi<Array<{ id: string; filename: string; status: string }>>(id ? `/printer/orders/${id}/artwork` : null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [handover, setHandover] = useState<string | null>(null);

  const action = async (name: string, reason?: string) => {
    setBusy(name);
    setError(null);
    try {
      const result = await api<{ handover_code: string | null }>(`/printer/orders/${id}/actions`, {
        body: { action: name, expectedRevision: job.data?.revision ?? 0, reason, idempotencyKey: `${id}-${name}-${job.data?.revision}` },
      });
      if (result.handover_code) setHandover(result.handover_code);
      job.reload();
      artwork.reload();
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(null);
    }
  };

  const nextSteps: Array<{ action: string; label: string; variant?: 'primary' | 'secondary' }> = [
    { action: 'start_production', label: 'Start printing' },
    { action: 'finish_printing', label: 'Printing done' },
    { action: 'finish_finishing', label: 'Finishing done' },
    { action: 'quality_passed', label: 'Quality passed' },
    { action: 'dispatch', label: 'Dispatched' },
  ];

  return (
    <div className="container stack">
      <DataState state={job}>
        {job.data ? (
          <>
            <PageTitle
              title={job.data.reference}
              subtitle={`${job.data.spec.quantity} × ${job.data.spec.productCode.replace(/-/g, ' ')} · ${job.data.status_message}`}
              actions={<StageBadge stage={job.data.stage} label={job.data.stage_label} />}
            />
            <div className="split">
              <div className="stack">
                <Card title="Production">
                  <dl className="kv">
                    <dt>Paper</dt>
                    <dd>
                      {job.data.spec.paperCode} · {job.data.spec.gsm}gm · {job.data.spec.sides} side(s)
                    </dd>
                    <dt>Finishing</dt>
                    <dd>{job.data.spec.finishing?.join(', ') || 'None'}</dd>
                    <dt>Ready by</dt>
                    <dd>{shortDate(job.data.ready_by)}</dd>
                  </dl>
                  <div className="row" style={{ marginTop: '0.9rem' }}>
                    {nextSteps.map((step) => (
                      <Button
                        key={step.action}
                        variant={job.data?.allowed_actions.includes(step.action) ? 'primary' : 'secondary'}
                        disabled={!job.data?.allowed_actions.includes(step.action)}
                        loading={busy === step.action}
                        onClick={() => void action(step.action)}
                      >
                        {step.label}
                      </Button>
                    ))}
                  </div>
                  {handover ? (
                    <Note tone="warn">
                      Delivery code <strong className="mono">{handover}</strong> — write it on the parcel. The customer needs
                      it to confirm receipt.
                    </Note>
                  ) : null}
                  <ErrorNote error={error} />
                  <div className="row" style={{ marginTop: '0.8rem' }}>
                    <Button variant="danger" onClick={() => void action('quality_failed', 'Rework needed')} loading={busy === 'quality_failed'}>
                      Flag for rework
                    </Button>
                    <Button variant="secondary" onClick={() => void action('raise_dispute', 'Shop raised an issue')}>
                      Raise an issue
                    </Button>
                  </div>
                </Card>

                <Card title="Artwork">
                  <DataState state={artwork}>
                    {artwork.data && artwork.data.length === 0 ? <Empty title="No approved artwork yet" /> : null}
                    <ul className="stack-sm" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
                      {artwork.data?.map((file) => (
                        <li key={file.id} className="row-between">
                          <span>{file.filename}</span>
                          <a className="btn btn-secondary btn-sm" href={`/api/files/${file.id}/download`}>
                            Download
                          </a>
                        </li>
                      ))}
                    </ul>
                  </DataState>
                  <p className="muted small" style={{ marginTop: '0.6rem' }}>
                    You can only open approved artwork, and only for jobs assigned to you.
                  </p>
                </Card>
              </div>
              <div className="stack">
                <Card title="Your payout">
                  <p className="price">
                    <Money cents={Number((job.data as unknown as { payout_cents?: number }).payout_cents ?? 0)} />
                  </p>
                  <p className="muted small">
                    Released after the customer confirms delivery. Printy pays out separately from the retail price you never
                    see.
                  </p>
                </Card>
                <Card title="History">
                  <Timeline events={job.data.events} />
                </Card>
              </div>
            </div>
          </>
        ) : null}
      </DataState>
    </div>
  );
}

interface RateEntry {
  product_code: string;
  paper_code: string;
  gsm: number;
  sides: number;
  unit_cost_cents: number;
  minimum_cents: number;
  setup_cents: number;
  lead_days: number;
}

export function PrinterRatesPage(): JSX.Element {
  const rateCard = useApi<{ rate_card: unknown; entries: RateEntry[] }>('/printer/rate-card');
  const [rows, setRows] = useState<RateEntry[]>([]);
  const [publish, setPublish] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [info, setInfo] = useState<string | null>(null);

  useEffect(() => {
    if (rateCard.data?.entries) setRows(rateCard.data.entries.map((entry) => ({ ...entry })));
  }, [rateCard.data]);

  const update = (index: number, patch: Partial<RateEntry>) =>
    setRows((current) => current.map((row, position) => (position === index ? { ...row, ...patch } : row)));

  const save = async () => {
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      await api('/printer/rate-card', {
        method: 'PUT',
        body: {
          entries: rows.map((row) => ({
            productCode: row.product_code,
            paperCode: row.paper_code,
            gsm: row.gsm,
            sides: row.sides,
            unitCostCents: row.unit_cost_cents,
            minimumCents: row.minimum_cents,
            setupCents: row.setup_cents,
            leadDays: row.lead_days,
          })),
          publish,
        },
      });
      setInfo(publish ? 'New rate card published. Managers now see these prices.' : 'Draft saved.');
      rateCard.reload();
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(false);
    }
  };

  const kes = (cents: number) => (cents / 100).toFixed(0);

  return (
    <div className="container stack">
      <PageTitle title="Rate card" subtitle="Your prices are the cost side of every quote. Publishing a new version replaces the old one atomically." />
      <Card>
        <DataState state={rateCard}>
          {rows.length === 0 ? <Empty title="No rates yet">Your rate card is what lets managers price work for you.</Empty> : null}
          {rows.length > 0 ? (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>Paper</th>
                    <th>GSM</th>
                    <th>Sides</th>
                    <th>Per unit (KES)</th>
                    <th>Minimum (KES)</th>
                    <th>Setup (KES)</th>
                    <th>Lead days</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row, index) => (
                    <tr key={`${row.product_code}-${row.paper_code}-${row.gsm}-${row.sides}`}>
                      <td>{row.product_code}</td>
                      <td>{row.paper_code}</td>
                      <td>{row.gsm}</td>
                      <td>{row.sides}</td>
                      <td>
                        <input
                          value={kes(row.unit_cost_cents)}
                          onChange={(event) => update(index, { unit_cost_cents: Math.round(Number(event.target.value || 0) * 100) })}
                          inputMode="decimal"
                        />
                      </td>
                      <td>
                        <input
                          value={kes(row.minimum_cents)}
                          onChange={(event) => update(index, { minimum_cents: Math.round(Number(event.target.value || 0) * 100) })}
                          inputMode="decimal"
                        />
                      </td>
                      <td>
                        <input
                          value={kes(row.setup_cents)}
                          onChange={(event) => update(index, { setup_cents: Math.round(Number(event.target.value || 0) * 100) })}
                          inputMode="decimal"
                        />
                      </td>
                      <td>
                        <input
                          value={row.lead_days}
                          onChange={(event) => update(index, { lead_days: Number(event.target.value || 0) })}
                          inputMode="numeric"
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
          <label className="chip" style={{ marginTop: '0.9rem' }}>
            <input type="checkbox" style={{ width: 'auto' }} checked={publish} onChange={(event) => setPublish(event.target.checked)} />
            Publish this version immediately
          </label>
          <ErrorNote error={error} />
          {info ? <Note tone="ok">{info}</Note> : null}
          <div className="row" style={{ marginTop: '0.8rem' }}>
            <Button onClick={() => void save()} loading={busy} disabled={rows.length === 0}>
              Save rate card
            </Button>
          </div>
        </DataState>
      </Card>
    </div>
  );
}

interface Payout {
  id: string;
  order_id: string;
  party: string;
  amount_cents: number;
  status: string;
  released_at: string | null;
  paid_at: string | null;
}

export function PrinterPayoutsPage(): JSX.Element {
  const payouts = useApi<{ payouts: Payout[]; total_paid_cents: number; total_due_cents: number }>('/printer/payouts');
  return (
    <div className="container stack">
      <PageTitle title="Payouts" subtitle="Released when the customer confirms delivery; paid by Printy operations with a transfer reference." />
      <DataState state={payouts}>
        {payouts.data ? (
          <>
            <div className="grid-3">
              <div className="stat">
                <p className="stat-label">Due</p>
                <p className="stat-value">
                  <Money cents={payouts.data.total_due_cents} />
                </p>
              </div>
              <div className="stat">
                <p className="stat-label">Paid to date</p>
                <p className="stat-value">
                  <Money cents={payouts.data.total_paid_cents} />
                </p>
              </div>
            </div>
            <Card title="History">
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Amount</th>
                      <th>Status</th>
                      <th>Released</th>
                      <th>Paid</th>
                    </tr>
                  </thead>
                  <tbody>
                    {payouts.data.payouts.length === 0 ? (
                      <tr>
                        <td colSpan={4}>
                          <Empty title="No payouts yet" />
                        </td>
                      </tr>
                    ) : null}
                    {payouts.data.payouts.map((payout) => (
                      <tr key={payout.id}>
                        <td>
                          <Money cents={payout.amount_cents} />
                        </td>
                        <td>
                          <StageBadge stage={payout.status === 'paid' ? 'completed' : payout.status === 'due' ? 'ready_for_dispatch' : 'disputed'} label={payout.status} />
                        </td>
                        <td>{shortDate(payout.released_at)}</td>
                        <td>{shortDate(payout.paid_at)}</td>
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
