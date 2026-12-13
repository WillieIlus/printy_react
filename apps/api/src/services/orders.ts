import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  DomainError,
  ORDER_STAGE_LABEL,
  allowedActions,
  assertTransition,
  nextAction,
  normalizeHandoverCode,
  generateHandoverCode,
  payoutEligible,
  presentOrder,
  type OrderAction,
  type OrderStage,
  type TransitionContext,
} from '@printy/domain';
import type { Db } from '../db/index.js';
import { get, insert, update } from '../db/index.js';
import { AppError, conflict, forbidden, notFound } from '../lib/errors.js';
import { newId } from '../lib/ids.js';
import { nowIso } from '../lib/time.js';
import { recordEvent } from './events.js';
import { notify } from './notifications.js';
import { listEvents } from './events.js';

export type ViewerRole = 'customer' | 'manager' | 'printer' | 'ops';

export interface AuthUser {
  id: string;
  role: ViewerRole;
  fullName: string;
  email: string;
}

export interface OrderRow {
  id: string;
  reference: string;
  request_id: string;
  quote_id: string;
  customer_id: string;
  manager_id: string | null;
  printer_id: string | null;
  stage: OrderStage;
  payment_state: string;
  total_cents: number;
  currency: string;
  ready_by: string | null;
  delivery_location: string;
  revision: number;
  artwork_waived: number;
  handover_attempts: number;
  dispatched_at: string | null;
  delivered_at: string | null;
  completed_at: string | null;
  cancelled_at: string | null;
  created_at: string;
  updated_at: string;
  product_code: string;
  spec_json: string;
  quantity: number;
  request_status: string;
  quote_version: number;
  quote_status: string;
  quote_expires_at: string;
  production_cost_cents: number;
  markup_cents: number;
  shop_payout_cents: number;
  manager_payout_cents: number;
  platform_fee_cents: number;
  policy_version: string;
  tier: string;
  customer_first_name: string | null;
  customer_full_name: string | null;
  customer_phone: string | null;
  customer_email: string | null;
  origin_manager_id: string | null;
  manager_name: string | null;
  printer_shop_name: string | null;
  assignment_id: string | null;
  assignment_status: string | null;
  assignment_payout_cents: number | null;
  assignment_expires_at: string | null;
  artwork_id: string | null;
  artwork_version: number | null;
  artwork_status: string | null;
  artwork_filename: string | null;
  artwork_review_note: string | null;
}

const ORDER_SELECT = `
  SELECT o.id, o.reference, o.request_id, o.quote_id, o.customer_id, o.manager_id, o.printer_id,
         o.stage, o.payment_state, o.total_cents, o.currency, o.ready_by, o.delivery_location,
         o.revision, o.artwork_waived, o.handover_attempts, o.dispatched_at, o.delivered_at,
         o.completed_at, o.cancelled_at, o.created_at, o.updated_at,
         r.product_code, r.spec_json, r.quantity, r.status AS request_status,
         q.version AS quote_version, q.status AS quote_status, q.expires_at AS quote_expires_at,
         q.production_cost_cents, q.markup_cents, f.shop_payout_cents, f.manager_payout_cents,
         f.platform_fee_cents, f.policy_version, f.tier,
         cu.full_name AS customer_full_name, cu.phone AS customer_phone, cu.email AS customer_email,
         cu.origin_manager_id,
         mu.full_name AS manager_name,
         pu_shop.shop_name AS printer_shop_name,
         a.id AS assignment_id, a.status AS assignment_status, a.payout_cents AS assignment_payout_cents,
         a.expires_at AS assignment_expires_at,
         af.id AS artwork_id, af.version AS artwork_version, af.status AS artwork_status,
         af.filename AS artwork_filename, af.review_note AS artwork_review_note
    FROM orders o
    JOIN requests r ON r.id = o.request_id
    JOIN quotes q ON q.id = o.quote_id
    JOIN quote_financials f ON f.quote_id = q.id
    JOIN users cu ON cu.id = o.customer_id
    LEFT JOIN users mu ON mu.id = o.manager_id
    LEFT JOIN users pu ON pu.id = o.printer_id
    LEFT JOIN printer_profiles pu_shop ON pu_shop.user_id = pu.id
    LEFT JOIN assignments a ON a.order_id = o.id AND a.status IN ('offered', 'accepted', 'in_progress')
    LEFT JOIN artwork_files af ON af.id = (
      SELECT id FROM artwork_files x WHERE x.order_id = o.id AND x.status <> 'superseded'
       ORDER BY x.version DESC LIMIT 1
    )
`;

export function loadOrder(db: Db, orderId: string): OrderRow | undefined {
  return get<OrderRow>(db, `${ORDER_SELECT} WHERE o.id = ?`, [orderId]);
}

export function loadOrderByReference(db: Db, reference: string): OrderRow | undefined {
  return get<OrderRow>(db, `${ORDER_SELECT} WHERE o.reference = ?`, [reference]);
}

export function assertCanViewOrder(order: OrderRow, user: AuthUser, offerPrinterId?: string | null): void {
  if (user.role === 'ops') return;
  if (user.role === 'customer' && order.customer_id === user.id) return;
  if (user.role === 'manager' && order.manager_id === user.id) return;
  if (user.role === 'printer' && (order.printer_id === user.id || (offerPrinterId ?? null) === user.id)) return;
  // Existential privacy: a wrong-scope viewer gets 404, never 403.
  throw notFound('Order not found');
}

export interface ViewerContext {
  user: AuthUser;
  /** Set for printer viewers so an offer they hold can be presented. */
  offerPrinterId?: string | null;
}

function stageContext(order: OrderRow): TransitionContext {
  return {
    artworkApproved: order.artwork_status === 'approved' || order.artwork_waived === 1,
    hasLiveAssignment: order.assignment_status === 'accepted' || order.assignment_status === 'in_progress',
  };
}

export function presentOrderFor(order: OrderRow, viewer: ViewerContext) {
  const role = viewer.user.role;
  const actions = allowedActions(order.stage, role === 'ops' ? 'ops' : role, stageContext(order));
  const isOriginManager = order.origin_manager_id !== null && order.origin_manager_id === order.manager_id;
  const dto = presentOrder(
    {
      id: order.id,
      reference: order.reference,
      request_id: order.request_id,
      quote_id: order.quote_id,
      customer_id: order.customer_id,
      manager_id: order.manager_id,
      printer_id: order.printer_id,
      stage: order.stage,
      payment_state: order.payment_state,
      total_cents: order.total_cents,
      currency: order.currency,
      ready_by: order.ready_by,
      revision: order.revision,
      created_at: order.created_at,
      spec: parseSpec(order.spec_json),
      delivery_location: order.delivery_location,
      artwork_status: (order.artwork_status as never) ?? 'none',
      artwork_version: order.artwork_version,
      assignment_status: order.assignment_status,
      payout_cents: order.assignment_payout_cents,
      manager_payout_cents: order.manager_payout_cents,
      customer_first_name: firstWord(order.customer_full_name),
      customer_full_name: order.customer_full_name,
      customer_phone: order.customer_phone,
      customer_email: order.customer_email,
      printer_display: order.printer_shop_name,
      handover_attempts: order.handover_attempts,
      production_cost_cents: order.production_cost_cents,
      ...(role === 'ops' ? { shop_payout_cents: order.shop_payout_cents, platform_fee_cents: order.platform_fee_cents } : {}),
    } as never,
    {
      audience: role,
      paymentVerified: order.payment_state === 'verified',
      isOriginManager,
    },
  );

  return {
    ...dto,
    allowed_actions: actions,
    next_action: nextAction(order.stage),
    quote: { id: order.quote_id, version: order.quote_version, expires_at: order.quote_expires_at },
    artwork_detail:
      order.artwork_id !== null
        ? {
            id: order.artwork_id,
            version: order.artwork_version,
            status: order.artwork_status,
            filename: role === 'printer' || role === 'customer' || role === 'manager' ? order.artwork_filename : null,
            review_note: order.artwork_review_note,
          }
        : null,
    assignment: order.assignment_id
      ? {
          id: order.assignment_id,
          status: order.assignment_status,
          expires_at: order.assignment_expires_at,
          ...(role === 'manager' || role === 'ops' || role === 'printer'
            ? { payout_cents: order.assignment_payout_cents }
            : {}),
        }
      : null,
  };
}

export function orderDetail(db: Db, order: OrderRow, viewer: ViewerContext) {
  const presented = presentOrderFor(order, viewer);
  const audience = viewer.user.role;
  const events = listEvents(db, 'order', order.id, audience).filter((event) => {
    // Internal money events are ops/manager only.
    if (audience === 'customer' || audience === 'printer') {
      return !event.type.includes('payout') && !event.type.includes('financial');
    }
    return true;
  });
  return { ...presented, events };
}

function firstWord(value: string | null): string | null {
  if (!value) return null;
  return value.trim().split(/\s+/)[0] ?? null;
}

function parseSpec(json: string): Record<string, unknown> {
  try {
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/* --------------------------------------------------------------- actions */

export interface ActionInput {
  db: Db;
  order: OrderRow;
  user: AuthUser;
  action: OrderAction;
  expectedRevision: number;
  reason?: string;
  handoverCode?: string;
  idempotencyKey?: string;
}

export interface ActionResult {
  order: OrderRow;
  stage: OrderStage;
  revision: number;
  handoverCode?: string;
  message: string;
}

const hashHandover = (salt: string, code: string): string =>
  createHash('sha256').update(`${salt}:${code}`).digest('hex');

export function applyOrderAction(input: ActionInput): ActionResult {
  const { db, user, action } = input;
  const order = loadOrder(db, input.order.id);
  if (!order) throw notFound('Order not found');
  const offer = order.assignment_id
    ? get<{ printer_id: string }>(db, 'SELECT printer_id FROM assignments WHERE id = ?', [order.assignment_id])
    : undefined;
  assertCanViewOrder(order, user, offer?.printer_id);

  if (order.revision !== input.expectedRevision) {
    throw conflict(
      'stale_revision',
      'This order changed since you loaded it. Refresh to see the latest state.',
      { expected_revision: String(input.expectedRevision), current_revision: String(order.revision) },
    );
  }

  const role = user.role === 'ops' ? 'ops' : user.role;
  let transition;
  try {
    transition = assertTransition(order.stage, action, role, stageContext(order));
  } catch (error) {
    if (error instanceof DomainError) {
      throw new AppError(409, error.code, error.message, error.fields);
    }
    throw error;
  }

  let handoverCode: string | undefined;
  const patch: Record<string, unknown> = {
    stage: transition.to,
    revision: order.revision + 1,
    updated_at: nowIso(),
  };

  if (action === 'dispatch') {
    handoverCode = generateHandoverCode((max) => randomBytes(1)[0]! % max);
    const salt = randomBytes(8).toString('hex');
    patch.handover_code_hash = hashHandover(salt, handoverCode);
    patch.handover_code_salt = salt;
    patch.dispatched_at = nowIso();
    patch.handover_attempts = 0;
  }

  if (action === 'confirm_receipt') {
    const provided = normalizeHandoverCode(input.handoverCode ?? '');
    const stored = get<{ handover_code_hash: string | null; handover_code_salt: string | null; handover_attempts: number }>(
      db,
      'SELECT handover_code_hash, handover_code_salt, handover_attempts FROM orders WHERE id = ?',
      [order.id],
    );
    if (!stored?.handover_code_hash || !stored.handover_code_salt) {
      throw conflict('handover_missing', 'This order has no delivery code. Contact Printy support.');
    }
    if (stored.handover_attempts >= 5) {
      throw conflict('handover_locked', 'Too many incorrect delivery codes. Contact Printy support to finish this order.');
    }
    const expected = Buffer.from(stored.handover_code_hash, 'hex');
    const actual = Buffer.from(hashHandover(stored.handover_code_salt, provided), 'hex');
    const matches = expected.length === actual.length && timingSafeEqual(expected, actual);
    if (!matches) {
      update(db, 'orders', 'id', order.id, { handover_attempts: stored.handover_attempts + 1, updated_at: nowIso() });
      recordEvent(db, {
        entityType: 'order',
        entityId: order.id,
        type: 'delivery_code_rejected',
        actorId: user.id,
        actorRole: user.role,
        metadata: { attempts: stored.handover_attempts + 1 },
      });
      throw new AppError(
        409,
        'handover_code_incorrect',
        `That delivery code is not right. ${4 - stored.handover_attempts} attempt(s) left.`,
      );
    }
    patch.delivered_at = nowIso();
  }

  if (action === 'cancel') {
    patch.cancelled_at = nowIso();
  }

  update(db, 'orders', 'id', order.id, patch);

  recordEvent(db, {
    entityType: 'order',
    entityId: order.id,
    type: action,
    actorId: user.id,
    actorRole: user.role,
    fromState: order.stage,
    toState: transition.to,
    metadata: input.reason ? { reason: input.reason } : {},
  });

  const stageLabel = ORDER_STAGE_LABEL[transition.to];
  notifyStageChange(db, order, transition.to, stageLabel);

  const refreshed = loadOrder(db, order.id);
  if (!refreshed) throw notFound('Order not found');

  return {
    order: refreshed,
    stage: transition.to,
    revision: patch.revision as number,
    ...(handoverCode ? { handoverCode } : {}),
    message: `Order is now ${stageLabel.customer.toLowerCase()}`,
  };
}

function notifyStageChange(db: Db, order: OrderRow, stage: OrderStage, labels: Record<string, string>): void {
  const params = { order_reference: order.reference, stage_label: labels.customer ?? stage };
  // Milestones are emailed; the in-between production chatter is in-app only. Emailing every
  // stage change trains people to ignore the mail that actually matters.
  if (stage === 'dispatched') {
    notify(db, { userId: order.customer_id, audience: 'customer', template: 'dispatched', params });
    notify(db, { userId: order.manager_id, audience: 'manager', template: 'dispatched', params });
    return;
  }
  if (stage === 'delivered' || stage === 'completed') {
    notify(db, { userId: order.customer_id, audience: 'customer', template: stage, params });
    notify(db, { userId: order.manager_id, audience: 'manager', template: stage, params });
    return;
  }
  if (stage === 'cancelled') {
    const resolved = { ...params, outcome: 'the order was cancelled' };
    notify(db, { userId: order.customer_id, audience: 'customer', template: 'dispute_resolved', params: resolved });
    notify(db, { userId: order.manager_id, audience: 'manager', template: 'dispute_resolved', params: resolved });
    return;
  }
  notify(db, { userId: order.customer_id, audience: 'customer', template: 'production_update', params, email: false });
  notify(db, { userId: order.manager_id, audience: 'manager', template: 'production_update', params, email: false });
  notify(db, { userId: order.printer_id, audience: 'printer', template: 'production_update', params, email: false });
}

export function canReleasePayouts(order: OrderRow, gate: 'delivered' | 'completed'): boolean {
  if (order.payment_state !== 'verified') return false;
  return payoutEligible(order.stage, gate);
}

export function assertManagerOwnsOrder(order: OrderRow, user: AuthUser): void {
  if (user.role !== 'manager' || order.manager_id !== user.id) {
    throw forbidden('Only the manager for this order can do that');
  }
}
