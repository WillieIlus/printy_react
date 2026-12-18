import { createHash } from 'node:crypto';
import {
  DEFAULT_FEE_POLICY,
  DomainError,
  assertQuoteAcceptable,
  canonicalize,
  estimateProduction,
  leadTimeFor,
  minimumMarkupCents,
  presentQuote,
  validateMarkup,
  type AcceptedTerms,
  type FeePolicy,
  type PrintSpec,
  type RateCard,
  type SpeedTierCode,
} from '@printy/domain';
import type { Db } from '../db/index.js';
import { get, insert, run, update } from '../db/index.js';
import { AppError, badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { newId, nextReferencePrefix } from '../lib/ids.js';
import { addDays, addHours, isPast, nowIso } from '../lib/time.js';
import { recordEvent } from './events.js';
import { notify } from './notifications.js';
import type { AuthUser } from './orders.js';

export interface RequestRow {
  id: string;
  reference: string;
  customer_id: string;
  manager_id: string | null;
  status: string;
  product_code: string;
  spec_json: string;
  quantity: number;
  target_date: string | null;
  delivery_location: string;
  notes: string;
  created_at: string;
}

export function loadRequest(db: Db, requestId: string): RequestRow | undefined {
  return get<RequestRow>(db, 'SELECT * FROM requests WHERE id = ?', [requestId]);
}

export function parseSpec(json: string): PrintSpec {
  return JSON.parse(json) as PrintSpec;
}

export function loadFeePolicy(db: Db): FeePolicy {
  const row = get<{ version: string; tiers_json: string; min_markup_multiple: number }>(
    db,
    'SELECT version, tiers_json, min_markup_multiple FROM fee_policies ORDER BY created_at DESC LIMIT 1',
  );
  if (!row) return DEFAULT_FEE_POLICY;
  return {
    version: row.version,
    currency: 'KES',
    minMarkupMultiple: row.min_markup_multiple,
    tiers: JSON.parse(row.tiers_json) as FeePolicy['tiers'],
  };
}

export function loadRateCard(db: Db, printerId: string): RateCard | null {
  const card = get<{ id: string }>(db, "SELECT id FROM rate_cards WHERE printer_id = ? AND status = 'published'", [printerId]);
  if (!card) return null;
  const entries = db
    .prepare('SELECT product_code, paper_code, gsm, sides, unit_cost_cents, minimum_cents, setup_cents, lead_days FROM rate_card_entries WHERE rate_card_id = ?')
    .all(card.id) as unknown as Array<{
    product_code: string;
    paper_code: string;
    gsm: number;
    sides: 1 | 2;
    unit_cost_cents: number;
    minimum_cents: number;
    setup_cents: number;
    lead_days: number;
  }>;
  const finishing = db
    .prepare('SELECT code, label, basis, unit_price_cents, minimum_cents FROM finishing_rates WHERE rate_card_id = ?')
    .all(card.id) as unknown as Array<{
    code: string;
    label: string;
    basis: 'per_unit' | 'flat';
    unit_price_cents: number;
    minimum_cents: number;
  }>;
  const speeds = db
    .prepare('SELECT code, multiplier_per_mille FROM speed_offers WHERE rate_card_id = ?')
    .all(card.id) as unknown as Array<{ code: SpeedTierCode; multiplier_per_mille: number }>;

  return {
    printerId,
    entries: entries.map((e) => ({
      productCode: e.product_code,
      paperCode: e.paper_code,
      gsm: e.gsm,
      sides: e.sides,
      unitCostCents: e.unit_cost_cents,
      minimumCents: e.minimum_cents,
      setupCents: e.setup_cents,
      leadDays: e.lead_days,
    })),
    finishing: finishing.map((f) => ({
      code: f.code,
      label: f.label,
      basis: f.basis,
      unitPriceCents: f.unit_price_cents,
      minimumCents: f.minimum_cents,
    })),
    speedTiers: speeds.map((s) => ({ code: s.code, multiplier: s.multiplier_per_mille / 1000 })),
  };
}

export interface EligiblePrinter {
  printerId: string;
  shopName: string;
  productionCostCents: number;
  leadDays: number;
  lines: readonly { code: string; label: string; amountCents: number }[];
}

/** Candidate printers for a spec, with the production cost each would charge. */
export function eligiblePrinters(db: Db, spec: PrintSpec): EligiblePrinter[] {
  const rows = db
    .prepare(
      `SELECT u.id, p.shop_name FROM users u
         JOIN printer_profiles p ON p.user_id = u.id
        WHERE u.role = 'printer' AND u.status = 'active'
          AND p.verification_status = 'verified' AND p.live_status = 'live'
        ORDER BY p.shop_name`,
    )
    .all() as unknown as Array<{ id: string; shop_name: string }>;

  const results: EligiblePrinter[] = [];
  for (const row of rows) {
    const card = loadRateCard(db, row.id);
    if (!card) continue;
    try {
      const estimate = estimateProduction(spec, card);
      if (!estimate.matched) continue;
      results.push({
        printerId: row.id,
        shopName: row.shop_name,
        productionCostCents: estimate.productionCostCents,
        leadDays: leadTimeFor(spec, card),
        lines: estimate.lines,
      });
    } catch {
      continue;
    }
  }
  return results.sort((a, b) => a.productionCostCents - b.productionCostCents);
}

export interface QuotePreview {
  productionCostCents: number;
  markupCents: number;
  clientTotalCents: number;
  shopPayoutCents: number;
  managerPayoutCents: number;
  platformFeeCents: number;
  feeWaived: boolean;
  tier: string;
  policyVersion: string;
  minimumMarkupCents: number;
  maxClientTotalCents: number;
  readyBy: string;
  lines: readonly { code: string; label: string; amountCents: number }[];
  floorLeadDays: number;
}

function isOriginClient(db: Db, customerId: string, managerId: string): boolean {
  const row = get<{ origin_manager_id: string | null }>(db, 'SELECT origin_manager_id FROM users WHERE id = ?', [customerId]);
  return row?.origin_manager_id === managerId;
}

export function previewQuote(
  db: Db,
  input: { requestId: string; managerId: string; printerId: string; markupCents: number; readyBy?: string | null },
): QuotePreview {
  const request = loadRequest(db, input.requestId);
  if (!request) throw notFound('Request not found');
  if (request.manager_id !== input.managerId) throw forbidden('This request is not assigned to you');
  const spec = parseSpec(request.spec_json);
  const card = loadRateCard(db, input.printerId);
  if (!card) throw badRequest('That printer has no published rate card');

  const estimate = estimateProduction(spec, card);
  if (!estimate.matched) throw badRequest(estimate.reason ?? 'That printer cannot produce this spec');

  const policy = loadFeePolicy(db);
  const feeWaived = isOriginClient(db, request.customer_id, input.managerId);
  let split;
  try {
    split = validateMarkup({
      productionCostCents: estimate.productionCostCents,
      markupCents: input.markupCents,
      policy,
      feeWaived,
    });
  } catch (error) {
    // Keep the domain's own code: the manager UI explains *which* rule failed
    // (markup_below_floor, client_price_above_cap, …), and a generic bad_request hides that.
    if (error instanceof DomainError) throw new AppError(400, error.code, error.message, error.fields);
    throw error;
  }

  const floorLeadDays = leadTimeFor(spec, card);
  const readyBy = input.readyBy ?? addDays(new Date(), floorLeadDays).toISOString();

  return {
    productionCostCents: split.productionCostCents,
    markupCents: split.markupCents,
    clientTotalCents: split.clientTotalCents,
    shopPayoutCents: split.shopPayoutCents,
    managerPayoutCents: split.managerPayoutCents,
    platformFeeCents: split.platformFeeCents,
    feeWaived: split.feeWaived,
    tier: split.tier,
    policyVersion: split.policyVersion,
    minimumMarkupCents: minimumMarkupCents(split.productionCostCents, policy, split.feeWaived),
    maxClientTotalCents: split.maxClientTotalCents,
    readyBy,
    lines: estimate.lines.map((line) => ({ code: line.code, label: line.label, amountCents: line.amountCents })),
    floorLeadDays,
  };
}

export function sendQuote(
  db: Db,
  input: {
    requestId: string;
    managerId: string;
    printerId: string;
    markupCents: number;
    expiresInHours?: number;
    readyBy?: string | null;
  },
): { quoteId: string; version: number; clientTotalCents: number } {
  const manager = get<{ verification_status: string }>(
    db,
    'SELECT verification_status FROM manager_profiles WHERE user_id = ?',
    [input.managerId],
  );
  if (!manager || manager.verification_status !== 'verified') {
    throw forbidden('Your manager account must be verified before you can send quotes');
  }

  const request = loadRequest(db, input.requestId);
  if (!request) throw notFound('Request not found');
  if (request.manager_id !== input.managerId) throw forbidden('This request is not assigned to you');
  if (!['submitted', 'assigned', 'quoted'].includes(request.status)) {
    throw conflict('request_closed', 'This request can no longer be quoted');
  }

  const preview = previewQuote(db, input);
  const latest = get<{ version: number }>(
    db,
    'SELECT MAX(version) AS version FROM quotes WHERE request_id = ?',
    [request.id],
  );
  const version = (latest?.version ?? 0) + 1;
  const quoteId = newId('qt');
  const expiresAt = addHours(new Date(), input.expiresInHours ?? 48).toISOString();

  insert(db, 'quotes', {
    id: quoteId,
    request_id: request.id,
    manager_id: input.managerId,
    printer_id: input.printerId,
    version,
    status: 'sent',
    production_cost_cents: preview.productionCostCents,
    markup_cents: preview.markupCents,
    client_total_cents: preview.clientTotalCents,
    currency: 'KES',
    ready_by: preview.readyBy,
    expires_at: expiresAt,
    policy_version: preview.policyVersion,
    tier: preview.tier,
    fee_waived: preview.feeWaived ? 1 : 0,
    created_at: nowIso(),
    sent_at: nowIso(),
  });

  preview.lines.forEach((line, index) => {
    insert(db, 'quote_lines', {
      id: newId('ql'),
      quote_id: quoteId,
      code: line.code,
      label: line.label,
      quantity: 1,
      unit_price_cents: line.amountCents,
      amount_cents: line.amountCents,
      position: index,
    });
  });

  insert(db, 'quote_financials', {
    quote_id: quoteId,
    shop_payout_cents: preview.shopPayoutCents,
    manager_payout_cents: preview.managerPayoutCents,
    platform_fee_cents: preview.platformFeeCents,
    client_total_cents: preview.clientTotalCents,
    fee_waived: preview.feeWaived ? 1 : 0,
    policy_version: preview.policyVersion,
    tier: preview.tier,
    locked_at: nowIso(),
  });

  // Supersede the previous version only after the new row exists: the pointer is a real
  // foreign key, so writing it first would violate the schema it is meant to protect.
  run(
    db,
    `UPDATE quotes SET status = 'superseded', superseded_by_id = ? WHERE request_id = ? AND status = 'sent' AND id <> ?`,
    [quoteId, request.id, quoteId],
  );

  run(db, "UPDATE requests SET status = 'quoted', updated_at = ? WHERE id = ?", [nowIso(), request.id]);

  recordEvent(db, {
    entityType: 'quote',
    entityId: quoteId,
    type: version === 1 ? 'quote_sent' : 'quote_revised',
    actorId: input.managerId,
    actorRole: 'manager',
    fromState: null,
    toState: 'sent',
    metadata: { version, client_total_cents: preview.clientTotalCents },
  });

  notify(db, {
    userId: request.customer_id,
    audience: 'customer',
    template: version === 1 ? 'quote_sent' : 'quote_revised',
    params: {
      manager_name: get<{ full_name: string }>(db, 'SELECT full_name FROM users WHERE id = ?', [input.managerId])?.full_name,
      total_cents: preview.clientTotalCents,
      summary: `${request.quantity} × ${request.product_code}`,
      expires_label: expiresAt.slice(0, 10),
      version,
      request_reference: request.reference,
    },
  });

  return { quoteId, version, clientTotalCents: preview.clientTotalCents };
}

const ORDER_SEQUENCE_PREFIX = 'ORD';

function nextOrderReference(db: Db, now: Date): string {
  const prefix = nextReferencePrefix(ORDER_SEQUENCE_PREFIX, now);
  const row = get<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM orders WHERE reference LIKE ?', [`${prefix}-%`]);
  const sequence = (row?.n ?? 0) + 1;
  return `${prefix}-${String(sequence).padStart(4, '0')}`;
}

export interface AcceptResult {
  orderId: string;
  reference: string;
  totalCents: number;
  paymentId: string;
  alreadyAccepted: boolean;
}

export function acceptQuote(
  db: Db,
  input: { quoteId: string; customer: AuthUser; expectedVersion: number; idempotencyKey?: string },
): AcceptResult {
  const quote = get<Record<string, string | number | null>>(db, 'SELECT * FROM quotes WHERE id = ?', [input.quoteId]);
  if (!quote) throw notFound('Quote not found');
  const request = loadRequest(db, String(quote.request_id));
  if (!request) throw notFound('Request not found');
  if (request.customer_id !== input.customer.id) throw notFound('Quote not found');

  // Ownership is checked before we look at the resulting order: an early replay answer here
  // would otherwise confirm to a stranger that a quote was accepted, and leak its reference.
  const existing = get<{ id: string; reference: string; total_cents: number }>(
    db,
    'SELECT id, reference, total_cents FROM orders WHERE quote_id = ?',
    [input.quoteId],
  );
  if (existing) {
    const payment = get<{ id: string }>(db, 'SELECT id FROM payments WHERE order_id = ?', [existing.id]);
    return {
      orderId: existing.id,
      reference: existing.reference,
      totalCents: existing.total_cents,
      paymentId: payment?.id ?? '',
      alreadyAccepted: true,
    };
  }
  if (Number(quote.version) !== input.expectedVersion) {
    throw conflict('version_mismatch', 'This quote changed. Refresh and review the latest version.');
  }

  const latest = get<{ version: number }>(db, 'SELECT MAX(version) AS version FROM quotes WHERE request_id = ?', [request.id]);
  try {
    assertQuoteAcceptable({
      status: quote.status as never,
      version: Number(quote.version),
      latestVersion: latest?.version ?? Number(quote.version),
      expiresAt: String(quote.expires_at),
      now: new Date(),
    });
  } catch (error) {
    if (error instanceof DomainError) throw new AppError(409, error.code, error.message, error.fields);
    throw error;
  }

  const financials = get<Record<string, number>>(db, 'SELECT * FROM quote_financials WHERE quote_id = ?', [input.quoteId]);
  if (!financials) throw conflict('quote_incomplete', 'This quote has no locked price. Ask your manager to resend it.');

  const orderId = newId('ord');
  const reference = nextOrderReference(db, new Date());
  const timestamp = nowIso();
  const lines = db
    .prepare('SELECT label, amount_cents FROM quote_lines WHERE quote_id = ? ORDER BY position')
    .all(input.quoteId) as unknown as Array<{ label: string; amount_cents: number }>;

  insert(db, 'orders', {
    id: orderId,
    reference,
    request_id: request.id,
    quote_id: input.quoteId,
    customer_id: request.customer_id,
    manager_id: request.manager_id,
    printer_id: quote.printer_id,
    stage: 'awaiting_payment',
    payment_state: 'not_started',
    total_cents: Number(quote.client_total_cents),
    currency: 'KES',
    ready_by: quote.ready_by,
    delivery_location: request.delivery_location,
    revision: 0,
    created_at: timestamp,
    updated_at: timestamp,
  });

  const terms: AcceptedTerms = {
    order_reference: reference,
    quote_id: input.quoteId,
    quote_version: Number(quote.version),
    currency: 'KES',
    total_cents: Number(quote.client_total_cents),
    production_cost_cents: financials.production_cost_cents ?? Number(quote.production_cost_cents),
    markup_cents: Number(quote.markup_cents),
    shop_payout_cents: financials.shop_payout_cents ?? 0,
    manager_payout_cents: financials.manager_payout_cents ?? 0,
    platform_fee_cents: financials.platform_fee_cents ?? 0,
    fee_waived: Number(quote.fee_waived) === 1,
    policy_version: String(quote.policy_version),
    tier: String(quote.tier),
    ready_by: quote.ready_by === null ? null : String(quote.ready_by),
    spec: JSON.parse(request.spec_json) as Record<string, unknown>,
    lines: lines.map((line) => ({ label: line.label, amount_cents: line.amount_cents })),
    accepted_at: timestamp,
  };
  const hash = createHash('sha256').update(canonicalize(terms)).digest('hex');

  insert(db, 'order_terms', {
    id: newId('ot'),
    order_id: orderId,
    quote_id: input.quoteId,
    version: Number(quote.version),
    total_cents: Number(quote.client_total_cents),
    hash,
    snapshot_json: canonicalize(terms),
    accepted_by: input.customer.id,
    accepted_at: timestamp,
  });

  const paymentId = newId('pay');
  insert(db, 'payments', {
    id: paymentId,
    order_id: orderId,
    quote_id: input.quoteId,
    customer_id: request.customer_id,
    amount_cents: Number(quote.client_total_cents),
    currency: 'KES',
    state: 'not_started',
    provider: 'simulator',
    idempotency_key: input.idempotencyKey ?? null,
    created_at: timestamp,
    updated_at: timestamp,
  });

  run(db, "UPDATE quotes SET status = 'accepted' WHERE id = ?", [input.quoteId]);
  run(
    db,
    "UPDATE quotes SET status = 'superseded', superseded_by_id = ? WHERE request_id = ? AND status = 'sent' AND id <> ?",
    [input.quoteId, request.id, input.quoteId],
  );
  run(db, "UPDATE requests SET status = 'accepted', updated_at = ? WHERE id = ?", [timestamp, request.id]);

  recordEvent(db, {
    entityType: 'order',
    entityId: orderId,
    type: 'quote_accepted',
    actorId: input.customer.id,
    actorRole: 'customer',
    fromState: null,
    toState: 'awaiting_payment',
    metadata: { quote_id: input.quoteId, version: Number(quote.version), terms_hash: hash },
  });

  notify(db, {
    userId: request.manager_id,
    audience: 'manager',
    template: 'quote_accepted',
    params: { order_reference: reference, total_cents: Number(quote.client_total_cents) },
  });

  return { orderId, reference, totalCents: Number(quote.client_total_cents), paymentId, alreadyAccepted: false };
}

export function declineQuote(db: Db, input: { quoteId: string; customerId: string; reason?: string }): void {
  const quote = get<{ request_id: string; status: string; manager_id: string }>(db, 'SELECT request_id, status, manager_id FROM quotes WHERE id = ?', [input.quoteId]);
  if (!quote) throw notFound('Quote not found');
  const request = loadRequest(db, quote.request_id);
  if (!request || request.customer_id !== input.customerId) throw notFound('Quote not found');
  if (quote.status !== 'sent') throw conflict('quote_not_open', 'This quote is no longer open');
  run(db, "UPDATE quotes SET status = 'declined' WHERE id = ?", [input.quoteId]);
  run(db, "UPDATE requests SET status = 'declined', updated_at = ? WHERE id = ?", [nowIso(), request.id]);
  recordEvent(db, {
    entityType: 'quote',
    entityId: input.quoteId,
    type: 'quote_declined',
    actorId: input.customerId,
    actorRole: 'customer',
    fromState: 'sent',
    toState: 'declined',
    metadata: input.reason ? { reason: input.reason } : {},
  });
  notify(db, {
    userId: quote.manager_id,
    audience: 'manager',
    template: 'quote_declined',
    params: { request_reference: request.reference },
  });
}

export function requestQuoteChange(db: Db, input: { quoteId: string; customerId: string; note: string }): void {
  const quote = get<{ request_id: string; status: string; manager_id: string }>(db, 'SELECT request_id, status, manager_id FROM quotes WHERE id = ?', [input.quoteId]);
  if (!quote) throw notFound('Quote not found');
  const request = loadRequest(db, quote.request_id);
  if (!request || request.customer_id !== input.customerId) throw notFound('Quote not found');
  if (quote.status !== 'sent') throw conflict('quote_not_open', 'This quote is no longer open');
  run(db, 'UPDATE quotes SET change_requested_at = ?, change_request_note = ? WHERE id = ?', [
    nowIso(),
    input.note,
    input.quoteId,
  ]);
  recordEvent(db, {
    entityType: 'quote',
    entityId: input.quoteId,
    type: 'quote_change_requested',
    actorId: input.customerId,
    actorRole: 'customer',
    metadata: { note: input.note },
  });
  notify(db, {
    userId: quote.manager_id,
    audience: 'manager',
    template: 'quote_change_requested',
    params: { request_reference: request.reference, note: input.note },
  });
}

export function quoteView(db: Db, quoteId: string, audience: 'customer' | 'manager' | 'printer' | 'ops') {
  const quote = get<Record<string, never>>(
    db,
    `SELECT q.*, f.shop_payout_cents, f.manager_payout_cents, f.platform_fee_cents
       FROM quotes q JOIN quote_financials f ON f.quote_id = q.id WHERE q.id = ?`,
    [quoteId],
  ) as unknown as Record<string, string | number | null> | undefined;
  if (!quote) throw notFound('Quote not found');
  const lines = db
    .prepare('SELECT label, amount_cents FROM quote_lines WHERE quote_id = ? ORDER BY position')
    .all(quoteId) as unknown as Array<{ label: string; amount_cents: number }>;

  return presentQuote(
    {
      id: String(quote.id),
      request_id: String(quote.request_id),
      manager_id: String(quote.manager_id),
      version: Number(quote.version),
      status: String(quote.status),
      client_total_cents: Number(quote.client_total_cents),
      currency: String(quote.currency),
      markup_cents: Number(quote.markup_cents),
      production_cost_cents: Number(quote.production_cost_cents),
      manager_payout_cents: Number(quote.manager_payout_cents),
      shop_payout_cents: Number(quote.shop_payout_cents),
      platform_fee_cents: Number(quote.platform_fee_cents),
      policy_version: String(quote.policy_version),
      tier: String(quote.tier),
      fee_waived: Number(quote.fee_waived) === 1,
      ready_by: quote.ready_by === null ? null : String(quote.ready_by),
      expires_at: String(quote.expires_at),
      created_at: String(quote.created_at),
      lines: lines.map((line) => ({ label: line.label, amount_cents: line.amount_cents })),
    },
    audience,
  );
}

export function latestQuoteForRequest(db: Db, requestId: string) {
  return get<Record<string, string | number | null>>(
    db,
    'SELECT * FROM quotes WHERE request_id = ? ORDER BY version DESC LIMIT 1',
    [requestId],
  );
}

/** Sweep: expire sent quotes whose deadline has passed. Idempotent. */
export function expireQuotes(db: Db, now: Date = new Date()): number {
  const due = db
    .prepare("SELECT id, request_id FROM quotes WHERE status = 'sent' AND expires_at <= ?")
    .all(now.toISOString()) as unknown as Array<{ id: string; request_id: string }>;
  for (const quote of due) {
    run(db, "UPDATE quotes SET status = 'expired' WHERE id = ?", [quote.id]);
    recordEvent(db, {
      entityType: 'quote',
      entityId: quote.id,
      type: 'quote_expired',
      actorId: null,
      actorRole: 'system',
      fromState: 'sent',
      toState: 'expired',
    });
    const open = get<{ n: number }>(
      db,
      "SELECT COUNT(*) AS n FROM quotes WHERE request_id = ? AND status = 'sent'",
      [quote.request_id],
    );
    if ((open?.n ?? 0) === 0) {
      run(db, "UPDATE requests SET status = 'expired', updated_at = ? WHERE id = ? AND status = 'quoted'", [nowIso(), quote.request_id]);
    }
  }
  return due.length;
}

export function assertNotExpired(expiresAt: string): void {
  if (isPast(expiresAt)) throw conflict('quote_expired', 'This quote has expired');
}
