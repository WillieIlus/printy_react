import type { Db } from '../db/index.js';
import { get, insert, update } from '../db/index.js';
import { conflict, forbidden, notFound } from '../lib/errors.js';
import { newId } from '../lib/ids.js';
import { addHours, isPast, nowIso } from '../lib/time.js';
import { recordEvent } from './events.js';
import { notify } from './notifications.js';
import { applyOrderAction, assertManagerOwnsOrder, loadOrder, type AuthUser } from './orders.js';

export function offerAssignment(
  db: Db,
  input: { orderId: string; manager: AuthUser; printerId: string; expiresInHours?: number },
) {
  const order = loadOrder(db, input.orderId);
  if (!order) throw notFound('Order not found');
  assertManagerOwnsOrder(order, input.manager);

  if (order.payment_state !== 'verified') {
    throw conflict('payment_not_verified', 'The payment must be verified before offering the job');
  }
  const artworkApproved = order.artwork_status === 'approved' || order.artwork_waived === 1;
  if (!artworkApproved) {
    throw conflict('artwork_not_approved', 'Approve the artwork before offering the job to a printer');
  }
  if (order.stage !== 'ready_to_start') {
    throw conflict('not_ready', 'This order is not waiting for a printer');
  }

  const printer = get<{ id: string; verification_status: string; live_status: string; shop_name: string }>(
    db,
    `SELECT u.id, p.verification_status, p.live_status, p.shop_name
       FROM users u JOIN printer_profiles p ON p.user_id = u.id
      WHERE u.id = ? AND u.role = 'printer' AND u.status = 'active'`,
    [input.printerId],
  );
  if (!printer) throw notFound('Printer not found');
  if (printer.verification_status !== 'verified') throw conflict('printer_unverified', 'That printer is not verified yet');
  if (printer.live_status !== 'live') throw conflict('printer_offline', 'That printer is not accepting work');

  const financials = get<{ shop_payout_cents: number }>(db, 'SELECT shop_payout_cents FROM quote_financials WHERE quote_id = ?', [
    order.quote_id,
  ]);
  if (!financials) throw conflict('quote_incomplete', 'This order has no locked payout');

  const existing = get<{ id: string; printer_id: string; status: string }>(
    db,
    "SELECT id, printer_id, status FROM assignments WHERE order_id = ? AND status IN ('offered','accepted','in_progress')",
    [order.id],
  );
  if (existing) {
    if (existing.printer_id === input.printerId && existing.status === 'offered') {
      return { assignmentId: existing.id, alreadyOffered: true };
    }
    throw conflict('assignment_exists', 'This order already has a printer offer in progress');
  }

  const assignmentId = newId('asg');
  const expiresAt = addHours(new Date(), input.expiresInHours ?? 12).toISOString();
  insert(db, 'assignments', {
    id: assignmentId,
    order_id: order.id,
    printer_id: input.printerId,
    status: 'offered',
    payout_cents: financials.shop_payout_cents,
    expires_at: expiresAt,
    created_at: nowIso(),
    updated_at: nowIso(),
  });

  recordEvent(db, {
    entityType: 'assignment',
    entityId: assignmentId,
    type: 'assignment_offered',
    actorId: input.manager.id,
    actorRole: 'manager',
    fromState: null,
    toState: 'offered',
    metadata: { printer_id: input.printerId },
  });

  notify(db, {
    userId: input.printerId,
    audience: 'printer',
    template: 'offer_received',
    params: {
      summary: `${order.quantity} × ${order.product_code}`,
      payout_cents: financials.shop_payout_cents,
      ready_by_label: order.ready_by ? order.ready_by.slice(0, 10) : 'as agreed',
      order_reference: order.reference,
    },
  });

  return { assignmentId, expiresAt };
}

export function respondToOffer(
  db: Db,
  input: { assignmentId: string; printer: AuthUser; decision: 'accept' | 'decline'; reason?: string },
) {
  const assignment = get<Record<string, string | number>>(db, 'SELECT * FROM assignments WHERE id = ?', [input.assignmentId]);
  if (!assignment) throw notFound('Offer not found');
  if (assignment.printer_id !== input.printer.id) throw notFound('Offer not found');
  if (assignment.status !== 'offered') throw conflict('offer_not_open', 'This offer is no longer open');
  if (isPast(String(assignment.expires_at))) throw conflict('offer_expired', 'This offer has expired');

  const order = loadOrder(db, String(assignment.order_id));
  if (!order) throw notFound('Order not found');

  if (input.decision === 'decline') {
    update(db, 'assignments', 'id', input.assignmentId, {
      status: 'declined',
      declined_at: nowIso(),
      decline_reason: input.reason ?? '',
      updated_at: nowIso(),
    });
    recordEvent(db, {
      entityType: 'assignment',
      entityId: input.assignmentId,
      type: 'assignment_declined',
      actorId: input.printer.id,
      actorRole: 'printer',
      fromState: 'offered',
      toState: 'declined',
      metadata: { reason: input.reason ?? '' },
    });
    notify(db, {
      userId: order.manager_id,
      audience: 'manager',
      template: 'offer_declined',
      params: { order_reference: order.reference },
    });
    return { status: 'declined' as const };
  }

  const result = applyOrderAction({
    db,
    order,
    user: input.printer,
    action: 'assignment_accepted',
    expectedRevision: order.revision,
  });

  update(db, 'assignments', 'id', input.assignmentId, { status: 'accepted', accepted_at: nowIso(), updated_at: nowIso() });
  update(db, 'orders', 'id', order.id, { printer_id: input.printer.id, updated_at: nowIso() });

  recordEvent(db, {
    entityType: 'assignment',
    entityId: input.assignmentId,
    type: 'assignment_accepted',
    actorId: input.printer.id,
    actorRole: 'printer',
    fromState: 'offered',
    toState: 'accepted',
  });
  notify(db, {
    userId: order.customer_id,
    audience: 'customer',
    template: 'offer_accepted',
    params: { order_reference: order.reference },
  });

  return { status: 'accepted' as const, stage: result.stage, revision: result.revision };
}

export function expireOffers(db: Db, now: Date = new Date()): number {
  const stale = db
    .prepare("SELECT id, order_id FROM assignments WHERE status = 'offered' AND expires_at <= ?")
    .all(now.toISOString()) as unknown as Array<{ id: string; order_id: string }>;
  for (const offer of stale) {
    update(db, 'assignments', 'id', offer.id, { status: 'expired', updated_at: nowIso() });
    recordEvent(db, {
      entityType: 'assignment',
      entityId: offer.id,
      type: 'assignment_expired',
      actorId: null,
      actorRole: 'system',
      fromState: 'offered',
      toState: 'expired',
    });
  }
  return stale.length;
}

export function listOffersForPrinter(db: Db, printerId: string) {
  return db
    .prepare(
      `SELECT a.id, a.order_id, a.status, a.payout_cents, a.expires_at, a.created_at,
              o.reference, o.ready_by, r.product_code, r.quantity, o.stage
         FROM assignments a
         JOIN orders o ON o.id = a.order_id
         JOIN requests r ON r.id = o.request_id
        WHERE a.printer_id = ? AND a.status IN ('offered','accepted','in_progress')
        ORDER BY a.created_at DESC`,
    )
    .all(printerId) as unknown as Array<Record<string, unknown>>;
}

export function printerOwnsOrder(db: Db, orderId: string, printerId: string): boolean {
  const row = get<{ n: number }>(
    db,
    "SELECT COUNT(*) AS n FROM assignments WHERE order_id = ? AND printer_id = ? AND status IN ('accepted','in_progress','completed')",
    [orderId, printerId],
  );
  return (row?.n ?? 0) > 0;
}

export function assertPrinterAssigned(order: { id: string; printer_id: string | null }, printerId: string): void {
  if (order.printer_id !== printerId) throw forbidden('This job is not assigned to your shop');
}
