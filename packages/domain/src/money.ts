/**
 * Money rules for Printy.
 *
 * Everything is integer KES cents. No floats, ever. Whole-shilling rounding happens
 * exactly once, at the boundary where a client-facing amount is produced, and is
 * asserted again before a payment is initiated (M-Pesa only accepts whole KES).
 *
 * The split invariant is:
 *   shopPayout + managerPayout + platformFee === clientTotal
 * The fee is the residual, so the invariant holds by construction; it is still asserted
 * because a future change to the formula must fail loudly rather than quietly unbalance
 * the books.
 */

export type Cents = number;

export const KES = 100; // minor units per shilling

export class DomainError extends Error {
  readonly code: string;
  readonly fields: Record<string, string>;

  constructor(code: string, message: string, fields: Record<string, string> = {}) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
    this.fields = fields;
  }
}

export function assertCents(value: number, label = 'amount'): Cents {
  if (!Number.isFinite(value) || !Number.isInteger(value)) {
    throw new DomainError('invalid_amount', `${label} must be an integer number of cents`);
  }
  if (value < 0) {
    throw new DomainError('invalid_amount', `${label} cannot be negative`);
  }
  return value;
}

/** Round half up to whole shillings. The single rounding point for client-facing money. */
export function toWholeKes(cents: Cents): Cents {
  assertCents(cents);
  return Math.floor((cents + KES / 2) / KES) * KES;
}

export function isWholeKes(cents: Cents): boolean {
  return Math.abs(cents) % KES === 0;
}

export function requireWholeKes(cents: Cents, label = 'amount'): Cents {
  if (!isWholeKes(cents)) {
    throw new DomainError(
      'amount_not_whole_shillings',
      `${label} must be whole KES before it reaches the payment provider (got ${formatKes(cents)})`,
    );
  }
  return cents;
}

export function formatKes(cents: Cents): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const shillings = Math.floor(abs / KES);
  const remainder = abs % KES;
  const grouped = String(shillings).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return remainder === 0
    ? `${sign}KES ${grouped}`
    : `${sign}KES ${grouped}.${String(remainder).padStart(2, '0')}`;
}

export interface FeeTier {
  /** Inclusive upper bound of production cost in cents; null = no upper bound. */
  readonly maxProductionCents: number | null;
  readonly shopFloorMultiple: number;
  readonly managerCommissionCap: number;
  readonly maxClientMultiple: number;
}

export interface FeePolicy {
  readonly version: string;
  readonly currency: 'KES';
  readonly minMarkupMultiple: number;
  readonly tiers: readonly FeeTier[];
}

/**
 * Seeded policy. Mirrors the legacy tiers (floor multiples 1.00/1.05/1.08, commission caps
 * 60/45/35%, max client multiples 3.00/2.50/2.00 of production cost) so behaviour is
 * comparable, but it is now a versioned row snapshotted on every quote.
 */
export const DEFAULT_FEE_POLICY: FeePolicy = {
  version: '2026-12-01',
  currency: 'KES',
  minMarkupMultiple: 1.05,
  tiers: [
    { maxProductionCents: 1000 * KES, shopFloorMultiple: 1.0, managerCommissionCap: 0.6, maxClientMultiple: 3.0 },
    { maxProductionCents: 10000 * KES, shopFloorMultiple: 1.05, managerCommissionCap: 0.45, maxClientMultiple: 2.5 },
    { maxProductionCents: null, shopFloorMultiple: 1.08, managerCommissionCap: 0.35, maxClientMultiple: 2.0 },
  ],
};

export function tierFor(productionCostCents: Cents, policy: FeePolicy): FeeTier {
  for (const tier of policy.tiers) {
    if (tier.maxProductionCents === null) return tier;
    if (productionCostCents < tier.maxProductionCents) return tier;
  }
  const last = policy.tiers[policy.tiers.length - 1];
  if (!last) throw new DomainError('policy_invalid', 'Fee policy has no tiers');
  return last;
}

const TIER_NAMES = ['tier_a', 'tier_b', 'tier_c', 'tier_d', 'tier_e'];

export function tierName(productionCostCents: Cents, policy: FeePolicy): string {
  let index = 0;
  for (const tier of policy.tiers) {
    if (tier.maxProductionCents === null || productionCostCents < tier.maxProductionCents) break;
    index += 1;
  }
  return TIER_NAMES[Math.min(index, TIER_NAMES.length - 1)] ?? 'tier_a';
}

export interface SplitInput {
  readonly productionCostCents: Cents;
  readonly markupCents: Cents;
  readonly feeWaived: boolean;
  readonly policy: FeePolicy;
}

export interface Split {
  readonly productionCostCents: Cents;
  readonly markupCents: Cents;
  readonly clientTotalCents: Cents;
  readonly shopPayoutCents: Cents;
  readonly managerPayoutCents: Cents;
  readonly platformFeeCents: Cents;
  readonly feeWaived: boolean;
  readonly tier: string;
  readonly policyVersion: string;
  readonly appliedMarkupMultiple: number;
  readonly maxClientTotalCents: Cents;
}

export function computeSplit(input: SplitInput): Split {
  const production = assertCents(input.productionCostCents, 'production cost');
  const markup = assertCents(input.markupCents, 'markup');
  const tier = tierFor(production, input.policy);

  // Client-facing amounts are whole shillings by definition (M-Pesa cannot carry cents),
  // so a fractional input is a caller bug that must not be rounded away silently.
  requireWholeKes(production, 'production cost');
  requireWholeKes(markup, 'markup');

  if (production <= 0) {
    throw new DomainError('invalid_production_cost', 'Production cost must be positive');
  }

  const clientTotal = production + markup;
  const shopPayoutRaw = production * tier.shopFloorMultiple;

  const shopPayout = toWholeKes(shopPayoutRaw);
  const managerPayout = input.feeWaived
    ? toWholeKes(Math.max(clientTotal - shopPayout, 0))
    : toWholeKes(Math.min(markup, Math.floor(markup * tier.managerCommissionCap)));
  const platformFee = toWholeKes(clientTotal - shopPayout - managerPayout);

  const maxClientTotal = toWholeKes(production * tier.maxClientMultiple);

  const split: Split = {
    productionCostCents: production,
    markupCents: markup,
    clientTotalCents: clientTotal,
    shopPayoutCents: shopPayout,
    managerPayoutCents: managerPayout,
    platformFeeCents: platformFee,
    feeWaived: input.feeWaived,
    tier: tierName(production, input.policy),
    policyVersion: input.policy.version,
    appliedMarkupMultiple: Number((clientTotal / production).toFixed(4)),
    maxClientTotalCents: maxClientTotal,
  };

  assertSplitInvariant(split);
  return split;
}

export function assertSplitInvariant(split: Split): void {
  const sum = split.shopPayoutCents + split.managerPayoutCents + split.platformFeeCents;
  if (sum !== split.clientTotalCents) {
    throw new DomainError(
      'split_imbalance',
      `Split components sum to ${sum} but client total is ${split.clientTotalCents}`,
    );
  }
  if (split.platformFeeCents < 0) {
    throw new DomainError('negative_platform_fee', 'Platform fee cannot be negative');
  }
  if (split.shopPayoutCents > split.clientTotalCents) {
    throw new DomainError('shop_payout_exceeds_total', 'Shop payout cannot exceed the client total');
  }
  for (const key of ['clientTotalCents', 'shopPayoutCents', 'managerPayoutCents'] as const) {
    requireWholeKes(split[key], key);
  }
}

/**
 * The smallest markup this quote may carry. Rejects rather than clamps: a manager who tries
 * to send a loss-making quote is told the floor, not silently corrected.
 */
export function minimumMarkupCents(productionCostCents: Cents, policy: FeePolicy, feeWaived = false): Cents {
  const production = assertCents(productionCostCents, 'production cost');
  const tier = tierFor(production, policy);
  // Multiples are decimal fractions; a raw float multiply can land 3e-12 above an exact
  // shilling (e.g. 1.05 - 1 = 0.050000000000000044) which would round a floor up by a
  // whole shilling. Epsilon-correct before ceiling so the documented examples hold.
  const ceilShillings = (value: number) => Math.ceil(value - 1e-6);
  const percentFloor = ceilShillings(production * (policy.minMarkupMultiple - 1));
  const shopUplift = Math.max(0, production * (tier.shopFloorMultiple - 1));
  const commissionRoom = feeWaived
    ? shopUplift
    : shopUplift / Math.max(0.0001, 1 - tier.managerCommissionCap);
  let candidate = ceilShillings(Math.max(percentFloor, commissionRoom) / KES) * KES;

  // Step up by one shilling until whole-KES rounding leaves a non-negative fee.
  for (let guard = 0; guard < 1000; guard += 1) {
    const split = computeSplit({ productionCostCents: production, markupCents: candidate, feeWaived, policy });
    if (split.platformFeeCents >= 0) return candidate;
    candidate += KES;
  }
  throw new DomainError('markup_floor_unresolvable', 'Could not resolve a valid minimum markup');
}

export function validateMarkup(input: {
  productionCostCents: Cents;
  markupCents: Cents;
  policy: FeePolicy;
  feeWaived?: boolean;
}): Split {
  const { productionCostCents, markupCents, policy } = input;
  const feeWaived = input.feeWaived ?? false;
  const floor = minimumMarkupCents(productionCostCents, policy, feeWaived);
  if (markupCents < floor) {
    throw new DomainError(
      'markup_below_floor',
      `Markup must be at least ${formatKes(floor)} for a production cost of ${formatKes(productionCostCents)}`,
      { markup_cents: `Minimum is ${formatKes(floor)}` },
    );
  }
  const split = computeSplit({ productionCostCents, markupCents, feeWaived, policy });
  if (split.clientTotalCents > split.maxClientTotalCents) {
    throw new DomainError(
      'client_price_above_cap',
      `Client price cannot exceed ${formatKes(split.maxClientTotalCents)} for this production cost`,
      { markup_cents: `Maximum client price is ${formatKes(split.maxClientTotalCents)}` },
    );
  }
  return split;
}
