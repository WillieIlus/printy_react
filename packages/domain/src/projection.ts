/**
 * The privacy boundary.
 *
 * One table of allowed fields per resource per audience, and presenters that build DTOs by
 * picking from it. Nothing else may serialise a row: `assertNoForbiddenFields` is used by
 * tests to prove that a key is *absent*, not null, for every audience it must not reach.
 *
 * The legacy system enforced the same rules four different ways (permission classes,
 * per-actor serializers, a key-stripping projection and ad-hoc scope helpers), which is how
 * it kept leaking.
 */
import type { ActorRole, OrderStage } from './workflow.js';
import { CUSTOMER_STAGE_COPY, ORDER_STAGE_LABEL, nextAction, type OrderAction } from './workflow.js';

export type Audience = 'customer' | 'manager' | 'printer' | 'ops';

/** Keys that must never appear in a payload for the given audience. */
export const FORBIDDEN_FIELDS: Record<Audience, readonly string[]> = {
  customer: [
    'shop_id',
    'printer_id',
    'shop_name',
    'printer_name',
    'shop_slug',
    'production_cost_cents',
    'shop_payout_cents',
    'platform_fee_cents',
    'markup_cents',
    'margin_cents',
    'policy_version',
    'tier',
    'manager_payout_cents',
    'internal_notes',
    'handover_code_hash',
    'provider_ref',
    'storage_key',
  ],
  manager: [
    'platform_fee_cents',
    'shop_payout_cents',
    'internal_cost_uplift_cents',
    'handover_code_hash',
    'storage_key',
    'password_hash',
    'session_token',
  ],
  printer: [
    'customer_email',
    'customer_phone',
    'customer_last_name',
    'customer_id',
    'client_total_cents',
    'total_cents',
    'platform_fee_cents',
    'markup_cents',
    'margin_cents',
    'manager_payout_cents',
    'handover_code_hash',
    'provider_ref',
    'storage_key',
    'internal_notes',
  ],
  ops: ['password_hash', 'session_token', 'handover_code_hash', 'storage_key'],
};

const NAME_FIELDS = ['shop_name', 'printer_name', 'shop_id', 'printer_id', 'shop_slug'];

function pick<T extends Record<string, unknown>>(row: T, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    if (key in row) out[key] = row[key];
  }
  return out;
}

function stripForbidden(payload: Record<string, unknown>, audience: Audience): Record<string, unknown> {
  const forbidden = new Set(FORBIDDEN_FIELDS[audience]);
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (forbidden.has(key)) continue;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      out[key] = stripForbidden(value as Record<string, unknown>, audience);
    } else if (Array.isArray(value)) {
      out[key] = value.map((item) =>
        item && typeof item === 'object' ? stripForbidden(item as Record<string, unknown>, audience) : item,
      );
    } else {
      out[key] = value;
    }
  }
  return out;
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
  revision: number;
  created_at: string;
  spec: Record<string, unknown>;
  delivery_location: string;
  artwork_status: 'none' | 'pending_review' | 'approved' | 'changes_requested';
  artwork_version: number | null;
  assignment_status: string | null;
  payout_cents: number | null;
  manager_payout_cents?: number | null;
  customer_first_name?: string | null;
  customer_full_name?: string | null;
  customer_phone?: string | null;
  customer_email?: string | null;
  printer_display?: string | null;
  handover_code_hash?: string | null;
  handover_attempts?: number;
  allowed_actions?: OrderAction[];
}

export interface OrderContext {
  /** The viewer's role, used to pick labels. */
  audience: Audience;
  /** True when an assignment offer is live (printer-facing). */
  hasLiveOffer?: boolean;
  /** True when the manager is the customer's origin manager. */
  isOriginManager?: boolean;
  /** True when payment is verified (unlocks contact details for the manager). */
  paymentVerified?: boolean;
}

export function presentOrder(row: OrderRow, context: OrderContext): Record<string, unknown> {
  const audience = context.audience;
  const base = {
    id: row.id,
    reference: row.reference,
    stage: row.stage,
    stage_label: ORDER_STAGE_LABEL[row.stage][audience],
    payment_state: row.payment_state,
    currency: row.currency,
    ready_by: row.ready_by,
    revision: row.revision,
    created_at: row.created_at,
    spec: row.spec,
    artwork: {
      status: row.artwork_status,
      version: row.artwork_version,
    },
    allowed_actions: row.allowed_actions ?? [],
    next_action: nextAction(row.stage),
  };

  if (audience === 'customer') {
    return stripForbidden(
      {
        ...base,
        status_message: CUSTOMER_STAGE_COPY.customer[row.stage],
        total_cents: row.total_cents,
        delivery_location: row.delivery_location,
        assigned: row.assignment_status !== null && row.assignment_status !== 'offered',
      },
      'customer',
    );
  }

  if (audience === 'manager') {
    const contactVisible = context.paymentVerified === true || context.isOriginManager === true;
    return stripForbidden(
      {
        ...base,
        total_cents: row.total_cents,
        delivery_location: row.delivery_location,
        customer: {
          first_name: row.customer_first_name ?? null,
          full_name: contactVisible ? (row.customer_full_name ?? null) : null,
          phone: contactVisible ? (row.customer_phone ?? null) : null,
          email: contactVisible ? (row.customer_email ?? null) : null,
          contact_visible: contactVisible,
        },
        printer: row.printer_display ? { display_name: row.printer_display } : null,
        production_cost_cents: (row as unknown as Record<string, unknown>).production_cost_cents ?? null,
        manager_payout_cents: row.manager_payout_cents ?? null,
        assignment_status: row.assignment_status,
      },
      'manager',
    );
  }

  if (audience === 'printer') {
    return stripForbidden(
      {
        ...base,
        payout_cents: row.payout_cents,
        spec: row.spec,
        delivery_location: row.delivery_location,
        handover: row.stage === 'dispatched' ? { dispatched: true } : null,
      },
      'printer',
    );
  }

  return stripForbidden(
    {
      ...base,
      total_cents: row.total_cents,
      customer: {
        id: row.customer_id,
        first_name: row.customer_first_name ?? null,
        full_name: row.customer_full_name ?? null,
        phone: row.customer_phone ?? null,
        email: row.customer_email ?? null,
      },
      manager_id: row.manager_id,
      printer_id: row.printer_id,
      printer_display: row.printer_display ?? null,
      production_cost_cents: (row as unknown as Record<string, unknown>).production_cost_cents ?? null,
      manager_payout_cents: row.manager_payout_cents ?? null,
      shop_payout_cents: (row as unknown as Record<string, unknown>).shop_payout_cents ?? null,
      platform_fee_cents: (row as unknown as Record<string, unknown>).platform_fee_cents ?? null,
      assignment_status: row.assignment_status,
      handover_attempts: row.handover_attempts ?? 0,
      delivery_location: row.delivery_location,
    },
    'ops',
  );
}

export interface QuoteRow {
  id: string;
  request_id: string;
  manager_id: string;
  version: number;
  status: string;
  client_total_cents: number;
  currency: string;
  markup_cents: number;
  production_cost_cents: number;
  manager_payout_cents: number;
  shop_payout_cents?: number;
  platform_fee_cents?: number;
  policy_version?: string;
  tier?: string;
  fee_waived: boolean;
  ready_by: string | null;
  expires_at: string;
  created_at: string;
  lines: readonly { label: string; amount_cents: number }[];
}

export function presentQuote(row: QuoteRow, audience: Audience): Record<string, unknown> {
  const base = {
    id: row.id,
    request_id: row.request_id,
    version: row.version,
    status: row.status,
    currency: row.currency,
    ready_by: row.ready_by,
    expires_at: row.expires_at,
    created_at: row.created_at,
    lines: row.lines,
  };

  if (audience === 'customer') {
    return stripForbidden(
      { ...base, total_cents: row.client_total_cents, payable_now_cents: row.client_total_cents },
      'customer',
    );
  }
  if (audience === 'manager') {
    return stripForbidden(
      {
        ...base,
        total_cents: row.client_total_cents,
        production_cost_cents: row.production_cost_cents,
        markup_cents: row.markup_cents,
        manager_payout_cents: row.manager_payout_cents,
        fee_waived: row.fee_waived,
        tier: row.tier,
        policy_version: row.policy_version,
      },
      'manager',
    );
  }
  if (audience === 'printer') {
    return stripForbidden({ ...base, lines: row.lines }, 'printer');
  }
  return stripForbidden(
    {
      ...base,
      total_cents: row.client_total_cents,
      production_cost_cents: row.production_cost_cents,
      markup_cents: row.markup_cents,
      manager_payout_cents: row.manager_payout_cents,
      shop_payout_cents: row.shop_payout_cents,
      platform_fee_cents: row.platform_fee_cents,
      policy_version: row.policy_version,
      tier: row.tier,
    },
    'ops',
  );
}

export interface PaymentRow {
  id: string;
  order_id: string | null;
  quote_id: string;
  amount_cents: number;
  currency: string;
  state: string;
  provider: string;
  receipt: string | null;
  provider_ref: string | null;
  created_at: string;
  verified_at: string | null;
}

export function presentPayment(row: PaymentRow, audience: Audience): Record<string, unknown> {
  const base = {
    id: row.id,
    amount_cents: row.amount_cents,
    currency: row.currency,
    state: row.state,
    created_at: row.created_at,
    verified_at: row.verified_at,
  };
  if (audience === 'customer') {
    return stripForbidden({ ...base, receipt: row.receipt, order_id: row.order_id }, 'customer');
  }
  if (audience === 'manager') {
    return stripForbidden({ ...base, order_id: row.order_id, state_label: row.state }, 'manager');
  }
  if (audience === 'printer') {
    // Printers never see payment records at all.
    return {};
  }
  return stripForbidden(
    { ...base, order_id: row.order_id, quote_id: row.quote_id, provider: row.provider, provider_ref: row.provider_ref, receipt: row.receipt },
    'ops',
  );
}

export function presentAssignment(
  row: {
    id: string;
    order_id: string;
    status: string;
    payout_cents: number;
    expires_at: string;
    accepted_at: string | null;
    decline_reason: string | null;
  },
  audience: Audience,
): Record<string, unknown> {
  if (audience === 'printer') {
    return stripForbidden(
      {
        id: row.id,
        order_id: row.order_id,
        status: row.status,
        payout_cents: row.payout_cents,
        expires_at: row.expires_at,
        accepted_at: row.accepted_at,
      },
      'printer',
    );
  }
  return stripForbidden({ ...row }, audience);
}

export function assertNoForbiddenFields(payload: unknown, audience: Audience): void {
  const forbidden = new Set(FORBIDDEN_FIELDS[audience]);
  const found: string[] = [];
  const walk = (value: unknown) => {
    if (Array.isArray(value)) {
      value.forEach(walk);
      return;
    }
    if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
        if (forbidden.has(key)) found.push(key);
        walk(child);
      }
    }
  };
  walk(payload);
  if (found.length > 0) {
    throw new Error(`Forbidden fields for ${audience}: ${[...new Set(found)].join(', ')}`);
  }
}

export function audienceForRole(role: ActorRole): Audience {
  if (role === 'customer') return 'customer';
  if (role === 'manager') return 'manager';
  if (role === 'printer') return 'printer';
  return 'ops';
}

export { NAME_FIELDS };
