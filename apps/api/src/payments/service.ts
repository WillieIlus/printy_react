import { randomBytes } from 'node:crypto';
import { DomainError, PAYMENT_STATE_LABEL, type PaymentState } from '@printy/domain';
import type { Db } from '../db/index.js';
import { get, insert, run, update } from '../db/index.js';
import { AppError, conflict, notFound, unavailable } from '../lib/errors.js';
import { newId } from '../lib/ids.js';
import { addHours, nowIso } from '../lib/time.js';
import { recordAudit, recordEvent } from '../services/events.js';
import { notify } from '../services/notifications.js';
import { loadOrder } from '../services/orders.js';
import type { PaymentProvider, ProviderEvidence } from './provider.js';

const ATTEMPT_WINDOW_MINUTES = 10;

export interface PaymentRecord {
  id: string;
  order_id: string;
  quote_id: string;
  customer_id: string;
  amount_cents: number;
  currency: string;
  state: PaymentState;
  provider: string;
  provider_ref: string | null;
  receipt: string | null;
  created_at: string;
  updated_at: string;
  verified_at: string | null;
}

export function loadPaymentForOrder(db: Db, orderId: string): PaymentRecord | undefined {
  return get<PaymentRecord>(db, 'SELECT * FROM payments WHERE order_id = ? ORDER BY created_at DESC LIMIT 1', [orderId]);
}

export function normalisePhone(input: string): string {
  const digits = input.replace(/[^\d]/g, '');
  if (digits.startsWith('254') && digits.length === 12) return digits;
  if (digits.startsWith('0') && digits.length === 10) return `254${digits.slice(1)}`;
  if (digits.length === 9) return `254${digits}`;
  throw new AppError(400, 'invalid_phone', 'Enter a valid Safaricom phone number, for example 0712 345 678', {
    phone: 'Enter a valid Safaricom phone number',
  });
}

export interface StartPaymentResult {
  attemptId: string;
  providerRef: string;
  state: PaymentState;
  stateLabel: string;
  message: string;
  sandbox: boolean;
}

export function startPayment(
  db: Db,
  provider: PaymentProvider,
  input: { orderId: string; customerId: string; phone: string; paymentsEnabled: boolean },
): StartPaymentResult {
  if (!input.paymentsEnabled) {
    throw unavailable(
      'M-Pesa is not configured on this deployment, so payments cannot be taken. Nothing has been charged.',
    );
  }
  const order = loadOrder(db, input.orderId);
  if (!order) throw notFound('Order not found');
  if (order.customer_id !== input.customerId) throw notFound('Order not found');
  if (order.stage !== 'awaiting_payment') {
    throw conflict('not_payable', 'This order is not waiting for payment');
  }

  let payment = loadPaymentForOrder(db, order.id);
  if (!payment) {
    throw notFound('Payment not found for this order');
  }
  if (payment.state === 'verified') {
    throw conflict('already_paid', 'This order is already paid');
  }

  const phone = normalisePhone(input.phone);
  const attemptId = newId('pat');
  const initiatedAt = new Date();
  const initiated = provider.initiate({
    amountCents: payment.amount_cents,
    phone,
    reference: payment.id,
    callbackUrl: `/api/payments/callback/${payment.id}`,
  });

  if (initiated.status === 'rejected') {
    throw new AppError(400, 'payment_rejected', initiated.message, { phone: initiated.message });
  }

  insert(db, 'payment_attempts', {
    id: attemptId,
    payment_id: payment.id,
    state: 'pending',
    provider_ref: initiated.providerRef,
    phone,
    expected_amount_cents: payment.amount_cents,
    initiated_at: initiatedAt.toISOString(),
    expires_at: addHours(initiatedAt, ATTEMPT_WINDOW_MINUTES / 60).toISOString(),
    updated_at: initiatedAt.toISOString(),
  });

  update(db, 'payments', 'id', payment.id, {
    state: 'awaiting_confirmation',
    provider: provider.name,
    updated_at: nowIso(),
  });
  update(db, 'orders', 'id', order.id, { payment_state: 'awaiting_confirmation', updated_at: nowIso() });

  recordEvent(db, {
    entityType: 'payment',
    entityId: payment.id,
    type: 'payment_initiated',
    actorId: input.customerId,
    actorRole: 'customer',
    fromState: payment.state,
    toState: 'awaiting_confirmation',
    metadata: { provider: provider.name, amount_cents: payment.amount_cents },
  });

  notify(db, {
    userId: order.customer_id,
    audience: 'customer',
    template: 'payment_awaiting',
    params: { order_reference: order.reference, total_cents: payment.amount_cents },
  });

  return {
    attemptId,
    providerRef: initiated.providerRef,
    state: 'awaiting_confirmation',
    stateLabel: PAYMENT_STATE_LABEL.awaiting_confirmation,
    message: initiated.message,
    sandbox: provider.sandbox,
  };
}

export interface ApplyEvidenceResult {
  state: PaymentState;
  orderId: string;
  duplicate: boolean;
  reason?: string;
}

/**
 * The only path to `verified`.
 *
 * Every check happens server-side and inside one transaction: a signature-valid callback for
 * a reference we created, whose amount equals the expected amount, whose reference has not
 * already been used. Anything else becomes `needs_review` — never "paid".
 */
export function applyProviderEvidence(
  db: Db,
  provider: PaymentProvider,
  input: { rawBody: unknown; signature: string | undefined },
): ApplyEvidenceResult {
  let evidence: ProviderEvidence;
  try {
    evidence = provider.parseCallback(input.rawBody, input.signature);
  } catch (error) {
    if (error instanceof DomainError) throw new AppError(403, error.code, error.message);
    throw error;
  }
  if (!evidence.providerRef) throw new AppError(400, 'invalid_callback', 'Callback has no provider reference');

  const attempt = get<{
    id: string;
    payment_id: string;
    state: string;
    expected_amount_cents: number;
    provider_ref: string;
  }>(db, 'SELECT * FROM payment_attempts WHERE provider_ref = ?', [evidence.providerRef]);

  if (!attempt) {
    // Unknown reference: record nothing against a payment, refuse the callback.
    throw new AppError(404, 'unknown_reference', 'No payment attempt matches that reference');
  }

  const payment = get<PaymentRecord>(db, 'SELECT * FROM payments WHERE id = ?', [attempt.payment_id]);
  if (!payment) throw notFound('Payment not found');

  const duplicate = payment.state === 'verified' && payment.provider_ref === evidence.providerRef;
  if (duplicate) {
    return { state: 'verified', orderId: payment.order_id, duplicate: true };
  }

  insert(db, 'payment_evidence', {
    id: newId('pev'),
    attempt_id: attempt.id,
    provider_ref: evidence.providerRef,
    kind: evidence.outcome,
    amount_cents: evidence.amountCents,
    receipt: evidence.receipt,
    signature_valid: 1,
    payload_json: JSON.stringify(evidence.raw),
    created_at: nowIso(),
  });

  if (payment.state === 'verified') {
    // A different reference arriving after verification is a duplicate delivery of money we
    // did not expect: flag for review rather than silently ignore.
    update(db, 'payments', 'id', payment.id, { state: 'needs_review', updated_at: nowIso() });
    return { state: 'needs_review', orderId: payment.order_id, duplicate: false, reason: 'second_reference' };
  }

  const markAttempt = (state: string) =>
    update(db, 'payment_attempts', 'id', attempt.id, { state, updated_at: nowIso() });

  if (evidence.outcome === 'failed' || evidence.outcome === 'cancelled') {
    markAttempt('failed');
    update(db, 'payments', 'id', payment.id, { state: 'failed', updated_at: nowIso() });
    update(db, 'orders', 'id', payment.order_id, { payment_state: 'failed', updated_at: nowIso() });
    recordEvent(db, {
      entityType: 'payment',
      entityId: payment.id,
      type: `payment_${evidence.outcome}`,
      actorId: null,
      actorRole: 'system',
      fromState: payment.state,
      toState: 'failed',
    });
    return { state: 'failed', orderId: payment.order_id, duplicate: false };
  }

  const amountMatches = evidence.amountCents === attempt.expected_amount_cents;
  const isSuccess = evidence.outcome === 'success' || evidence.outcome === 'wrong_amount';

  if (!amountMatches || evidence.outcome === 'wrong_amount' || !evidence.receipt) {
    markAttempt('needs_review');
    update(db, 'payments', 'id', payment.id, {
      state: 'needs_review',
      provider_ref: evidence.providerRef,
      updated_at: nowIso(),
    });
    update(db, 'orders', 'id', payment.order_id, { payment_state: 'needs_review', updated_at: nowIso() });
    recordEvent(db, {
      entityType: 'payment',
      entityId: payment.id,
      type: 'payment_needs_review',
      actorId: null,
      actorRole: 'system',
      fromState: payment.state,
      toState: 'needs_review',
      metadata: { expected: attempt.expected_amount_cents, received: evidence.amountCents },
    });
    notify(db, {
      userId: payment.customer_id,
      audience: 'customer',
      template: 'payment_needs_review',
      params: { order_reference: payment.order_id },
    });
    return { state: 'needs_review', orderId: payment.order_id, duplicate: false, reason: 'amount_mismatch' };
  }

  if (!isSuccess) {
    throw new AppError(400, 'invalid_callback', 'Unrecognised provider outcome');
  }

  markAttempt('verified');
  update(db, 'payments', 'id', payment.id, {
    state: 'verified',
    provider_ref: evidence.providerRef,
    receipt: evidence.receipt,
    verified_at: nowIso(),
    updated_at: nowIso(),
  });

  const order = loadOrder(db, payment.order_id);
  if (!order) throw notFound('Order not found');
  const artworkApproved = order.artwork_status === 'approved' || order.artwork_waived === 1;
  const nextStage = artworkApproved ? 'ready_to_start' : 'awaiting_artwork';
  update(db, 'orders', 'id', order.id, {
    payment_state: 'verified',
    stage: nextStage,
    revision: order.revision + 1,
    updated_at: nowIso(),
  });

  recordEvent(db, {
    entityType: 'payment',
    entityId: payment.id,
    type: 'payment_verified',
    actorId: null,
    actorRole: 'system',
    fromState: payment.state,
    toState: 'verified',
    metadata: { receipt: evidence.receipt, amount_cents: evidence.amountCents },
  });
  recordEvent(db, {
    entityType: 'order',
    entityId: order.id,
    type: 'payment_verified',
    actorId: null,
    actorRole: 'system',
    fromState: order.stage,
    toState: nextStage,
  });

  notify(db, {
    userId: payment.customer_id,
    audience: 'customer',
    template: 'payment_verified',
    params: { order_reference: order.reference, amount_cents: evidence.amountCents, receipt: evidence.receipt },
  });
  notify(db, {
    userId: order.manager_id,
    audience: 'manager',
    template: 'payment_verified',
    params: { order_reference: order.reference, amount_cents: evidence.amountCents, receipt: evidence.receipt },
  });

  return { state: 'verified', orderId: payment.order_id, duplicate: false };
}

/** Operator resolution of an ambiguous payment. Audited; never callable by a browser flow. */
export function resolveNeedsReview(
  db: Db,
  input: { paymentId: string; opsUserId: string; decision: 'verify' | 'reject'; reason: string },
): PaymentState {
  const payment = get<PaymentRecord>(db, 'SELECT * FROM payments WHERE id = ?', [input.paymentId]);
  if (!payment) throw notFound('Payment not found');
  if (payment.state !== 'needs_review') throw conflict('not_in_review', 'This payment is not waiting for review');
  if (!input.reason.trim()) throw new AppError(400, 'reason_required', 'A reason is required', { reason: 'Explain the decision' });

  if (input.decision === 'reject') {
    update(db, 'payments', 'id', payment.id, { state: 'failed', updated_at: nowIso() });
    update(db, 'orders', 'id', payment.order_id, { payment_state: 'failed', updated_at: nowIso() });
    recordAudit(db, {
      actorId: input.opsUserId,
      action: 'payment.review.reject',
      entityType: 'payment',
      entityId: payment.id,
      reason: input.reason,
    });
    return 'failed';
  }

  const received = get<{ amount_cents: number | null; receipt: string | null }>(
    db,
    'SELECT amount_cents, receipt FROM payment_evidence WHERE attempt_id IN (SELECT id FROM payment_attempts WHERE payment_id = ?) ORDER BY created_at DESC LIMIT 1',
    [payment.id],
  );
  update(db, 'payments', 'id', payment.id, {
    state: 'verified',
    receipt: received?.receipt ?? null,
    verified_at: nowIso(),
    updated_at: nowIso(),
  });
  const order = loadOrder(db, payment.order_id);
  if (order) {
    const artworkApproved = order.artwork_status === 'approved' || order.artwork_waived === 1;
    update(db, 'orders', 'id', order.id, {
      payment_state: 'verified',
      stage: artworkApproved ? 'ready_to_start' : 'awaiting_artwork',
      revision: order.revision + 1,
      updated_at: nowIso(),
    });
  }
  recordAudit(db, {
    actorId: input.opsUserId,
    action: 'payment.review.verify',
    entityType: 'payment',
    entityId: payment.id,
    reason: input.reason,
    metadata: { override_reason: input.reason },
  });
  return 'verified';
}

/** Sweep: expire attempts whose window closed without evidence. Idempotent. */
export function expireStaleAttempts(db: Db, now: Date = new Date()): number {
  const stale = db
    .prepare("SELECT id, payment_id FROM payment_attempts WHERE state = 'pending' AND expires_at <= ?")
    .all(now.toISOString()) as unknown as Array<{ id: string; payment_id: string }>;
  for (const attempt of stale) {
    update(db, 'payment_attempts', 'id', attempt.id, { state: 'expired', updated_at: nowIso() });
    const payment = get<PaymentRecord>(db, 'SELECT * FROM payments WHERE id = ?', [attempt.payment_id]);
    if (payment && payment.state === 'awaiting_confirmation') {
      update(db, 'payments', 'id', payment.id, { state: 'expired', updated_at: nowIso() });
      update(db, 'orders', 'id', payment.order_id, { payment_state: 'expired', updated_at: nowIso() });
    }
  }
  return stale.length;
}

export function simulatorCallbackPayload(input: {
  providerRef: string;
  expectedAmountCents: number;
  outcome: 'success' | 'failed' | 'cancelled' | 'wrong_amount';
}): Record<string, unknown> {
  const amount =
    input.outcome === 'wrong_amount'
      ? Math.max(0, input.expectedAmountCents - 500)
      : input.expectedAmountCents;
  return {
    provider_ref: input.providerRef,
    outcome: input.outcome,
    amount_cents: amount,
    receipt: input.outcome === 'success' ? `SIM${randomBytes(4).toString('hex').toUpperCase()}` : null,
    simulated_at: nowIso(),
  };
}
