/**
 * Explicit state machines.
 *
 * The legacy system encoded the same journey four times (quote status, job status,
 * assignment status, payment status) and left the frontend to re-derive what stage came
 * next. Here the transitions are data, each transition names the one role allowed to take
 * it, and the API returns `allowed_actions` so the UI never invents a workflow.
 */
import { DomainError } from './money.js';

export type ActorRole = 'customer' | 'manager' | 'printer' | 'ops' | 'system';

export const ORDER_STAGES = [
  'awaiting_payment',
  'awaiting_artwork',
  'ready_to_start',
  'assigned',
  'in_production',
  'finishing',
  'quality_check',
  'ready_for_dispatch',
  'dispatched',
  'delivered',
  'completed',
  'cancelled',
  'disputed',
] as const;

export type OrderStage = (typeof ORDER_STAGES)[number];

export type OrderAction =
  | 'payment_verified'
  | 'artwork_approved'
  | 'artwork_waived'
  | 'assignment_accepted'
  | 'start_production'
  | 'finish_printing'
  | 'finish_finishing'
  | 'quality_passed'
  | 'quality_failed'
  | 'dispatch'
  | 'confirm_receipt'
  | 'close'
  | 'cancel'
  | 'raise_dispute'
  | 'resolve_dispute';

export interface Transition {
  readonly action: OrderAction;
  readonly to: OrderStage;
  readonly actors: readonly ActorRole[];
  readonly requiresArtworkApproved?: boolean;
  readonly requiresLiveAssignment?: boolean;
  readonly note?: string;
}

export const ORDER_TRANSITIONS: Record<OrderStage, readonly Transition[]> = {
  awaiting_payment: [
    { action: 'payment_verified', to: 'awaiting_artwork', actors: ['system'], note: 'Advance to ready_to_start instead when approved artwork already exists' },
    { action: 'cancel', to: 'cancelled', actors: ['customer', 'ops'] },
  ],
  awaiting_artwork: [
    { action: 'artwork_approved', to: 'ready_to_start', actors: ['manager', 'ops'] },
    { action: 'artwork_waived', to: 'ready_to_start', actors: ['ops'], note: 'Audited waiver: production without approved artwork' },
    { action: 'cancel', to: 'cancelled', actors: ['customer', 'ops'] },
    { action: 'raise_dispute', to: 'disputed', actors: ['customer', 'manager'] },
  ],
  ready_to_start: [
    { action: 'assignment_accepted', to: 'assigned', actors: ['printer'], requiresArtworkApproved: true },
    { action: 'cancel', to: 'cancelled', actors: ['ops'] },
    { action: 'raise_dispute', to: 'disputed', actors: ['customer', 'manager'] },
  ],
  assigned: [
    { action: 'start_production', to: 'in_production', actors: ['printer'] },
    { action: 'cancel', to: 'cancelled', actors: ['ops'] },
    { action: 'raise_dispute', to: 'disputed', actors: ['customer', 'manager', 'printer'] },
  ],
  in_production: [
    { action: 'finish_printing', to: 'finishing', actors: ['printer'] },
    { action: 'raise_dispute', to: 'disputed', actors: ['customer', 'manager', 'printer'] },
  ],
  finishing: [
    { action: 'finish_finishing', to: 'quality_check', actors: ['printer'] },
    { action: 'raise_dispute', to: 'disputed', actors: ['customer', 'manager', 'printer'] },
  ],
  quality_check: [
    { action: 'quality_passed', to: 'ready_for_dispatch', actors: ['printer', 'manager'] },
    { action: 'quality_failed', to: 'in_production', actors: ['printer', 'manager'], note: 'Rework: back to production' },
    { action: 'raise_dispute', to: 'disputed', actors: ['customer', 'manager', 'printer'] },
  ],
  ready_for_dispatch: [
    { action: 'dispatch', to: 'dispatched', actors: ['printer', 'manager', 'ops'] },
    { action: 'raise_dispute', to: 'disputed', actors: ['customer', 'manager', 'printer'] },
  ],
  dispatched: [
    { action: 'confirm_receipt', to: 'delivered', actors: ['customer'] },
    { action: 'raise_dispute', to: 'disputed', actors: ['customer', 'manager', 'ops'] },
  ],
  delivered: [
    { action: 'close', to: 'completed', actors: ['system', 'ops'] },
    { action: 'raise_dispute', to: 'disputed', actors: ['customer', 'manager', 'ops'] },
  ],
  completed: [],
  cancelled: [],
  disputed: [
    { action: 'resolve_dispute', to: 'completed', actors: ['ops'] },
    { action: 'cancel', to: 'cancelled', actors: ['ops'] },
  ],
};

export const ORDER_STAGE_LABEL: Record<OrderStage, Record<'customer' | 'manager' | 'printer' | 'ops', string>> = {
  awaiting_payment: { customer: 'Awaiting payment', manager: 'Awaiting payment', printer: 'Not assigned', ops: 'Awaiting payment' },
  awaiting_artwork: { customer: 'Artwork needed', manager: 'Artwork review', printer: 'Not assigned', ops: 'Awaiting artwork' },
  ready_to_start: { customer: 'Finding a printer', manager: 'Sourcing production', printer: 'Offer available', ops: 'Ready to assign' },
  assigned: { customer: 'Printer confirmed', manager: 'Printer confirmed', printer: 'Accepted', ops: 'Assigned' },
  in_production: { customer: 'Printing', manager: 'In production', printer: 'Printing', ops: 'In production' },
  finishing: { customer: 'Finishing', manager: 'Finishing', printer: 'Finishing', ops: 'Finishing' },
  quality_check: { customer: 'Quality check', manager: 'Quality check', printer: 'Quality check', ops: 'Quality check' },
  ready_for_dispatch: { customer: 'Ready for delivery', manager: 'Ready to dispatch', printer: 'Ready for handover', ops: 'Ready for dispatch' },
  dispatched: { customer: 'On the way', manager: 'Dispatched', printer: 'Dispatched', ops: 'Dispatched' },
  delivered: { customer: 'Delivered', manager: 'Delivered', printer: 'Delivered', ops: 'Delivered' },
  completed: { customer: 'Completed', manager: 'Completed', printer: 'Completed', ops: 'Completed' },
  cancelled: { customer: 'Cancelled', manager: 'Cancelled', printer: 'Cancelled', ops: 'Cancelled' },
  disputed: { customer: 'Under review', manager: 'Dispute open', printer: 'On hold', ops: 'Dispute open' },
};

export const CUSTOMER_STAGE_COPY: Record<'customer', Record<OrderStage, string>> = {
  customer: {
    awaiting_payment: 'Pay with M-Pesa to start your order. Your price will not change.',
    awaiting_artwork: 'Upload your artwork so your manager can check it before printing.',
    ready_to_start: 'Your manager is confirming the printer and start time.',
    assigned: 'A printer has taken your job and will start shortly.',
    in_production: 'Your job is on the press.',
    finishing: 'Your job is being cut, folded or laminated.',
    quality_check: 'The printer is checking quality before it leaves the shop.',
    ready_for_dispatch: 'Your job is packed and waiting for the rider.',
    dispatched: 'Your job is on the way. Use the delivery code to confirm you received it.',
    delivered: 'You confirmed delivery. Printy is releasing payment to the people who did the work.',
    completed: 'This order is complete. Thank you.',
    cancelled: 'This order was cancelled. Any payment you made is reviewed by Printy support.',
    disputed: 'Printy is reviewing this order. We will contact you with the outcome.',
  },
};

export function isTerminal(stage: OrderStage): boolean {
  return ORDER_TRANSITIONS[stage].length === 0;
}

export function transitionsFrom(stage: OrderStage): readonly Transition[] {
  return ORDER_TRANSITIONS[stage] ?? [];
}

export interface TransitionContext {
  readonly artworkApproved?: boolean;
  readonly hasLiveAssignment?: boolean;
}

export function allowedActions(
  stage: OrderStage,
  actor: ActorRole,
  context: TransitionContext = {},
): OrderAction[] {
  return transitionsFrom(stage)
    .filter((t) => t.actors.includes(actor) || (actor === 'ops' && t.actors.includes('system')))
    .filter((t) => !t.requiresArtworkApproved || context.artworkApproved === true)
    .filter((t) => !t.requiresLiveAssignment || context.hasLiveAssignment === true)
    .map((t) => t.action);
}

export function assertTransition(
  stage: OrderStage,
  action: OrderAction,
  actor: ActorRole,
  context: TransitionContext = {},
): Transition {
  const transition = transitionsFrom(stage).find((t) => t.action === action);
  if (!transition) {
    throw new DomainError(
      'invalid_transition',
      `"${action}" is not possible while the order is ${ORDER_STAGE_LABEL[stage][actor === 'system' ? 'ops' : actor]}`,
      { action },
    );
  }
  const permitted =
    transition.actors.includes(actor) || (actor === 'ops' && transition.actors.includes('system'));
  if (!permitted) {
    throw new DomainError('forbidden_transition', `Only ${transition.actors.join(' or ')} can do that`, { action });
  }
  if (transition.requiresArtworkApproved && context.artworkApproved !== true) {
    throw new DomainError('artwork_not_approved', 'Artwork must be approved before production starts');
  }
  if (transition.requiresLiveAssignment && context.hasLiveAssignment !== true) {
    throw new DomainError('no_assignment', 'There is no live assignment for this order');
  }
  return transition;
}

export interface NextAction {
  readonly audience: 'customer' | 'manager' | 'printer' | 'ops';
  readonly actor: ActorRole;
  readonly label: string;
}

export function nextAction(stage: OrderStage): NextAction | null {
  const map: Record<OrderStage, NextAction | null> = {
    awaiting_payment: { audience: 'customer', actor: 'customer', label: 'Pay with M-Pesa' },
    awaiting_artwork: { audience: 'customer', actor: 'customer', label: 'Upload artwork' },
    ready_to_start: { audience: 'manager', actor: 'manager', label: 'Offer the job to a printer' },
    assigned: { audience: 'printer', actor: 'printer', label: 'Start production' },
    in_production: { audience: 'printer', actor: 'printer', label: 'Mark printing finished' },
    finishing: { audience: 'printer', actor: 'printer', label: 'Mark finishing finished' },
    quality_check: { audience: 'printer', actor: 'printer', label: 'Record quality check' },
    ready_for_dispatch: { audience: 'printer', actor: 'printer', label: 'Dispatch with a delivery code' },
    dispatched: { audience: 'customer', actor: 'customer', label: 'Confirm you received it' },
    delivered: { audience: 'ops', actor: 'ops', label: 'Release payout' },
    completed: null,
    cancelled: null,
    disputed: { audience: 'ops', actor: 'ops', label: 'Review the dispute' },
  };
  return map[stage];
}

export type PayoutGate = 'delivered' | 'completed';

export function payoutEligible(stage: OrderStage, gate: PayoutGate): boolean {
  if (stage === 'completed') return true;
  if (gate === 'delivered' && stage === 'delivered') return true;
  return false;
}

/* ------------------------------------------------------------------ payments */

export const PAYMENT_STATES = [
  'not_started',
  'awaiting_confirmation',
  'verified',
  'failed',
  'cancelled',
  'expired',
  'needs_review',
] as const;

export type PaymentState = (typeof PAYMENT_STATES)[number];

export const PAYMENT_STATE_LABEL: Record<PaymentState, string> = {
  not_started: 'Not started',
  awaiting_confirmation: 'Awaiting confirmation',
  verified: 'Paid',
  failed: 'Failed',
  cancelled: 'Cancelled',
  expired: 'Timed out',
  needs_review: 'Being checked by Printy',
};

/** Only a provider-verified payment may ever render as "Paid". */
export function isVerified(state: PaymentState): boolean {
  return state === 'verified';
}

export function assertPaymentTransition(from: PaymentState, to: PaymentState): void {
  const allowed: Record<PaymentState, readonly PaymentState[]> = {
    not_started: ['awaiting_confirmation', 'cancelled', 'expired', 'failed'],
    awaiting_confirmation: ['verified', 'failed', 'expired', 'needs_review', 'cancelled'],
    needs_review: ['verified', 'failed'],
    verified: [],
    failed: ['awaiting_confirmation'],
    cancelled: [],
    expired: ['awaiting_confirmation'],
  };
  if (!allowed[from].includes(to)) {
    throw new DomainError('invalid_payment_transition', `A payment cannot move from ${from} to ${to}`);
  }
}

/* -------------------------------------------------------------------- quotes */

export const QUOTE_STATUSES = ['draft', 'sent', 'superseded', 'accepted', 'declined', 'expired'] as const;
export type QuoteStatus = (typeof QUOTE_STATUSES)[number];

export function assertQuoteAcceptable(input: {
  status: QuoteStatus;
  version: number;
  latestVersion: number;
  expiresAt: string;
  now: Date;
}): void {
  if (input.status === 'superseded' || input.version < input.latestVersion) {
    throw new DomainError(
      'quote_superseded',
      'This quote was replaced by a newer version. Refresh to see the latest price.',
    );
  }
  if (input.status === 'accepted') {
    throw new DomainError('quote_already_accepted', 'This quote has already been accepted.');
  }
  if (input.status === 'declined') {
    throw new DomainError('quote_declined', 'This quote was declined.');
  }
  if (input.status === 'expired' || new Date(input.expiresAt).getTime() <= input.now.getTime()) {
    throw new DomainError('quote_expired', 'This quote has expired. Ask your manager for an updated price.');
  }
  if (input.status !== 'sent') {
    throw new DomainError('quote_not_sent', 'This quote is not ready to be accepted.');
  }
}

/* --------------------------------------------------------------- assignments */

export const ASSIGNMENT_STATUSES = [
  'offered',
  'accepted',
  'in_progress',
  'completed',
  'declined',
  'expired',
  'withdrawn',
  'cancelled',
] as const;

export type AssignmentStatus = (typeof ASSIGNMENT_STATUSES)[number];

export function assertAssignmentAcceptable(status: AssignmentStatus, expiresAt: string, now: Date): void {
  if (status !== 'offered') {
    throw new DomainError('offer_not_open', 'This offer is no longer open.');
  }
  if (new Date(expiresAt).getTime() <= now.getTime()) {
    throw new DomainError('offer_expired', 'This offer has expired.');
  }
}
