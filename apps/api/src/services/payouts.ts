import { payoutEligible, type AcceptedTerms } from '@printy/domain';
import type { Db } from '../db/index.js';
import { get, insert, update } from '../db/index.js';
import { conflict, notFound } from '../lib/errors.js';
import { newId } from '../lib/ids.js';
import { nowIso } from '../lib/time.js';
import { recordAudit, recordEvent } from './events.js';
import { notify } from './notifications.js';
import { loadOrder } from './orders.js';

export interface PayoutRow {
  id: string;
  order_id: string;
  party: 'manager' | 'printer';
  party_user_id: string;
  amount_cents: number;
  status: string;
  released_by: string | null;
  released_at: string | null;
  attempt_no: number;
  failure_reason: string | null;
}

export function listPayoutsForOrder(db: Db, orderId: string): PayoutRow[] {
  return db.prepare('SELECT * FROM payouts WHERE order_id = ? ORDER BY party, attempt_no').all(orderId) as unknown as PayoutRow[];
}

export function listPayoutsForParty(db: Db, userId: string): PayoutRow[] {
  return db
    .prepare('SELECT * FROM payouts WHERE party_user_id = ? ORDER BY created_at DESC')
    .all(userId) as unknown as PayoutRow[];
}

/**
 * Releases payouts **from the accepted terms**, never from recomputation.
 *
 * Two-step and human: `release` marks money payable (released_by/at recorded, status `due`);
 * `mark paid` records the off-platform transfer. This build moves no money, and the product
 * never calls the held balance "escrow".
 */
export function releasePayouts(
  db: Db,
  input: { orderId: string; opsUserId: string; reason: string; gate: 'delivered' | 'completed' },
) {
  const order = loadOrder(db, input.orderId);
  if (!order) throw notFound('Order not found');
  if (!input.reason.trim()) throw conflict('reason_required', 'Give a reason for releasing the payout');
  if (order.payment_state !== 'verified') {
    throw conflict('payment_not_verified', 'The payment is not verified');
  }
  if (!payoutEligible(order.stage, input.gate)) {
    throw conflict(
      'not_releasable',
      input.gate === 'delivered'
        ? 'Payout can be released only after the customer confirms delivery'
        : 'Payout can be released only after the order is complete',
    );
  }
  const openDispute = get<{ n: number }>(
    db,
    "SELECT COUNT(*) AS n FROM disputes WHERE order_id = ? AND status IN ('open','reviewing')",
    [order.id],
  );
  if ((openDispute?.n ?? 0) > 0) throw conflict('dispute_open', 'There is an open dispute on this order');

  const existing = listPayoutsForOrder(db, order.id).filter((p) => p.status !== 'cancelled');
  if (existing.length > 0) {
    return { payouts: existing, alreadyReleased: true };
  }

  const terms = get<{ snapshot_json: string }>(db, 'SELECT snapshot_json FROM order_terms WHERE order_id = ?', [order.id]);
  if (!terms) throw conflict('terms_missing', 'This order has no accepted terms');
  const accepted = JSON.parse(terms.snapshot_json) as AcceptedTerms;

  const created: PayoutRow[] = [];
  const timestamp = nowIso();
  const parties: Array<{ party: 'manager' | 'printer'; userId: string | null; amount: number }> = [
    { party: 'manager', userId: order.manager_id, amount: accepted.manager_payout_cents },
    { party: 'printer', userId: order.printer_id, amount: accepted.shop_payout_cents },
  ];
  for (const entry of parties) {
    if (!entry.userId || entry.amount <= 0) continue;
    const id = newId('pyt');
    insert(db, 'payouts', {
      id,
      order_id: order.id,
      party: entry.party,
      party_user_id: entry.userId,
      amount_cents: entry.amount,
      status: 'due',
      released_by: input.opsUserId,
      released_at: timestamp,
      attempt_no: 1,
      created_at: timestamp,
      updated_at: timestamp,
    });
    created.push({
      id,
      order_id: order.id,
      party: entry.party,
      party_user_id: entry.userId,
      amount_cents: entry.amount,
      status: 'due',
      released_by: input.opsUserId,
      released_at: timestamp,
      attempt_no: 1,
      failure_reason: null,
    });
    recordEvent(db, {
      entityType: 'payout',
      entityId: id,
      type: 'payout_released',
      actorId: input.opsUserId,
      actorRole: 'ops',
      fromState: null,
      toState: 'due',
      metadata: { party: entry.party, amount_cents: entry.amount },
    });
    notify(db, {
      userId: entry.userId,
      audience: entry.party,
      template: 'payout_released',
      params: { order_reference: order.reference, amount_cents: entry.amount },
    });
  }

  recordAudit(db, {
    actorId: input.opsUserId,
    action: 'payout.release',
    entityType: 'order',
    entityId: order.id,
    reason: input.reason,
    metadata: { total_cents: accepted.total_cents },
  });

  return { payouts: created, alreadyReleased: false };
}

export function markPayoutPaid(
  db: Db,
  input: { payoutId: string; opsUserId: string; reference: string },
) {
  const payout = get<PayoutRow>(db, 'SELECT * FROM payouts WHERE id = ?', [input.payoutId]);
  if (!payout) throw notFound('Payout not found');
  if (payout.status !== 'due') throw conflict('payout_not_due', 'This payout is not waiting to be paid');
  if (!input.reference.trim()) throw conflict('reference_required', 'Record the transfer reference');
  update(db, 'payouts', 'id', payout.id, { status: 'paid', updated_at: nowIso() });
  recordAudit(db, {
    actorId: input.opsUserId,
    action: 'payout.mark_paid',
    entityType: 'payout',
    entityId: payout.id,
    reason: input.reference,
  });
  return { id: payout.id, status: 'paid' as const };
}

export function recordPayoutFailure(
  db: Db,
  input: { payoutId: string; opsUserId: string; reason: string },
) {
  const payout = get<PayoutRow>(db, 'SELECT * FROM payouts WHERE id = ?', [input.payoutId]);
  if (!payout) throw notFound('Payout not found');
  update(db, 'payouts', 'id', payout.id, { status: 'failed', failure_reason: input.reason, updated_at: nowIso() });
  recordAudit(db, {
    actorId: input.opsUserId,
    action: 'payout.failed',
    entityType: 'payout',
    entityId: payout.id,
    reason: input.reason,
  });
  return { id: payout.id, status: 'failed' as const };
}
