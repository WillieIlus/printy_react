/**
 * One pricing path. A rate card turns a spec into a production cost; a speed tier applies a
 * production-only multiplier; the money module turns that into a client price.
 *
 * There is deliberately no second calculator: the public estimator calls `estimateProduction`
 * with a synthetic rate card and reports a range, because a rate card cannot price a bespoke
 * spec exactly and pretending otherwise was a legacy defect (a "KES 0.00" price).
 */
import { DomainError, KES, type Cents, toWholeKes } from './money.js';

export const SPEED_TIERS = [
  { code: 'standard', label: 'Standard', multiplier: 1, extraDays: 0 },
  { code: 'faster', label: 'Faster', multiplier: 1.75, extraDays: 0 },
  { code: 'fastest', label: 'Fastest', multiplier: 2.625, extraDays: 0 },
] as const;

export type SpeedTierCode = (typeof SPEED_TIERS)[number]['code'];

export interface RateCardEntry {
  readonly productCode: string;
  readonly paperCode: string;
  readonly gsm: number;
  readonly sides: 1 | 2;
  readonly unitCostCents: Cents; // per finished piece
  readonly minimumCents: Cents;
  readonly setupCents: Cents;
  readonly leadDays: number;
}

export interface FinishingRate {
  readonly code: string;
  readonly label: string;
  readonly basis: 'per_unit' | 'flat';
  readonly unitPriceCents: Cents;
  readonly minimumCents: Cents;
}

export interface RateCard {
  readonly printerId: string;
  readonly entries: readonly RateCardEntry[];
  readonly finishing: readonly FinishingRate[];
  readonly speedTiers: readonly { code: SpeedTierCode; multiplier: number }[];
}

export interface PrintSpec {
  readonly productCode: string;
  readonly paperCode: string;
  readonly gsm: number;
  readonly sides: 1 | 2;
  readonly quantity: number;
  readonly finishing: readonly string[];
  readonly speed: SpeedTierCode;
}

export interface PriceLine {
  readonly code: string;
  readonly label: string;
  readonly amountCents: Cents;
}

export interface ProductionEstimate {
  readonly matched: boolean;
  readonly reason: string | null;
  readonly productionCostCents: Cents;
  readonly lines: readonly PriceLine[];
  readonly leadDays: number;
  readonly speedMultiplier: number;
}

const MAX_QUANTITY = 1_000_000;

export function validateSpec(spec: PrintSpec): void {
  const fields: Record<string, string> = {};
  if (!spec.productCode) fields.product = 'Choose a product';
  if (!spec.paperCode) fields.paper = 'Choose a paper';
  if (!Number.isInteger(spec.quantity) || spec.quantity <= 0) fields.quantity = 'Enter a quantity of at least 1';
  if (spec.quantity > MAX_QUANTITY) fields.quantity = `Quantity cannot exceed ${MAX_QUANTITY}`;
  if (![1, 2].includes(spec.sides)) fields.sides = 'Choose one or two sides';
  if (!Number.isFinite(spec.gsm) || spec.gsm < 60 || spec.gsm > 600) fields.gsm = 'Choose a paper weight';
  if (Object.keys(fields).length > 0) {
    throw new DomainError('invalid_spec', 'Check the print specification', fields);
  }
}

export function speedMultiplierFor(rateCard: RateCard, code: SpeedTierCode): number {
  const tier = rateCard.speedTiers.find((t) => t.code === code);
  if (!tier) throw new DomainError('unsupported_speed', 'This printer does not offer that turnaround');
  return tier.multiplier;
}

export function estimateProduction(spec: PrintSpec, rateCard: RateCard): ProductionEstimate {
  validateSpec(spec);
  const entry = rateCard.entries.find(
    (e) =>
      e.productCode === spec.productCode &&
      e.paperCode === spec.paperCode &&
      e.gsm === spec.gsm &&
      e.sides === spec.sides,
  );

  if (!entry) {
    return {
      matched: false,
      reason: 'This printer does not publish a rate for that paper and sides combination',
      productionCostCents: 0,
      lines: [],
      leadDays: 0,
      speedMultiplier: 1,
    };
  }

  const lines: PriceLine[] = [];
  const printAndPaper = entry.unitCostCents * spec.quantity;
  lines.push({
    code: 'print',
    label: `Printing and paper (${spec.quantity} × ${spec.sides === 2 ? 'double' : 'single'} sided, ${spec.gsm}gsm)`,
    amountCents: Math.ceil(printAndPaper),
  });

  let finishingTotal = 0;
  for (const code of spec.finishing) {
    const rate = rateCard.finishing.find((f) => f.code === code);
    if (!rate) {
      throw new DomainError('unsupported_finishing', `Finishing "${code}" is not offered by this printer`, {
        finishing: 'Remove the options this printer does not offer',
      });
    }
    const raw = rate.basis === 'per_unit' ? rate.unitPriceCents * spec.quantity : rate.unitPriceCents;
    const amount = Math.max(Math.ceil(raw), rate.minimumCents);
    finishingTotal += amount;
    lines.push({ code: `finishing:${rate.code}`, label: rate.label, amountCents: amount });
  }

  if (entry.setupCents > 0) {
    lines.push({ code: 'setup', label: 'Setup', amountCents: entry.setupCents });
  }

  const subtotal = lines.reduce((sum, line) => sum + line.amountCents, 0) + Math.max(0, 0);
  const base = Math.max(subtotal, entry.minimumCents);
  if (base > subtotal) {
    lines.push({ code: 'minimum', label: 'Minimum charge adjustment', amountCents: base - subtotal });
  }

  const multiplier = speedMultiplierFor(rateCard, spec.speed);
  // The speed uplift applies to production cost only (never to an already marked-up total).
  const speedUplift = Math.round(base * (multiplier - 1));
  if (speedUplift > 0) {
    lines.push({
      code: 'speed',
      label: `Rush production ×${multiplier.toFixed(3).replace(/0+$/, '').replace(/\.$/, '')}`,
      amountCents: speedUplift,
    });
  }

  const total = toWholeKes(base + speedUplift);
  return {
    matched: true,
    reason: null,
    productionCostCents: total,
    lines,
    leadDays: entry.leadDays,
    speedMultiplier: multiplier,
  };
}

/** Public estimator: a coarse range from a published sample card, never a shop's identity. */
export function estimateRange(spec: PrintSpec, rateCard: RateCard): {
  lowCents: Cents;
  highCents: Cents;
  matched: boolean;
} {
  const estimate = estimateProduction(spec, rateCard);
  if (!estimate.matched) return { lowCents: 0, highCents: 0, matched: false };
  const low = toWholeKes(Math.round(estimate.productionCostCents * 1.1));
  const high = toWholeKes(Math.round(estimate.productionCostCents * 1.45));
  return { lowCents: low, highCents: high, matched: true };
}

export function defaultSpeedTiers(): { code: SpeedTierCode; multiplier: number }[] {
  return SPEED_TIERS.map((tier) => ({ code: tier.code, multiplier: tier.multiplier }));
}

export function addDays(date: Date, days: number): Date {
  const copy = new Date(date.getTime());
  copy.setUTCDate(copy.getUTCDate() + days);
  return copy;
}

export function leadTimeFor(spec: PrintSpec, rateCard: RateCard): number {
  const base = rateCard.entries.find(
    (e) => e.productCode === spec.productCode && e.paperCode === spec.paperCode && e.gsm === spec.gsm && e.sides === spec.sides,
  );
  const lead = base?.leadDays ?? 3;
  if (spec.speed === 'fastest') return Math.max(1, Math.ceil(lead / 2));
  if (spec.speed === 'faster') return Math.max(1, Math.ceil((lead * 2) / 3));
  return lead;
}

export const SAMPLE_RATE_CARD: RateCard = {
  printerId: 'sample',
  entries: [
    { productCode: 'business-cards', paperCode: 'gloss', gsm: 350, sides: 1, unitCostCents: 6 * KES, minimumCents: 1500 * KES, setupCents: 500 * KES, leadDays: 3 },
    { productCode: 'business-cards', paperCode: 'gloss', gsm: 350, sides: 2, unitCostCents: 9 * KES, minimumCents: 2000 * KES, setupCents: 500 * KES, leadDays: 3 },
    { productCode: 'flyers-a5', paperCode: 'gloss', gsm: 130, sides: 2, unitCostCents: 12 * KES, minimumCents: 2500 * KES, setupCents: 800 * KES, leadDays: 4 },
    { productCode: 'flyers-a4', paperCode: 'bond', gsm: 100, sides: 1, unitCostCents: 14 * KES, minimumCents: 2500 * KES, setupCents: 800 * KES, leadDays: 4 },
    { productCode: 'posters-a3', paperCode: 'gloss', gsm: 170, sides: 1, unitCostCents: 60 * KES, minimumCents: 3000 * KES, setupCents: 1200 * KES, leadDays: 5 },
    { productCode: 'brochures-a4', paperCode: 'silk', gsm: 150, sides: 2, unitCostCents: 55 * KES, minimumCents: 5000 * KES, setupCents: 1500 * KES, leadDays: 6 },
  ],
  finishing: [
    { code: 'lamination-matt', label: 'Matt lamination', basis: 'per_unit', unitPriceCents: 3 * KES, minimumCents: 0 },
    { code: 'lamination-gloss', label: 'Gloss lamination', basis: 'per_unit', unitPriceCents: 2 * KES, minimumCents: 0 },
    { code: 'crease-fold', label: 'Crease and fold', basis: 'per_unit', unitPriceCents: 2 * KES, minimumCents: 500 * KES },
    { code: 'cutting', label: 'Cutting', basis: 'flat', unitPriceCents: 400 * KES, minimumCents: 0 },
  ],
  speedTiers: defaultSpeedTiers(),
};
