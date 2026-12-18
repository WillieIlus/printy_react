import { describe, expect, it } from 'vitest';
import { DEFAULT_FEE_POLICY, KES, validateMarkup } from '../src/money.js';
import { SAMPLE_RATE_CARD, estimateProduction, leadTimeFor, type PrintSpec } from '../src/pricing.js';

const spec: PrintSpec = {
  productCode: 'business-cards',
  paperCode: 'gloss',
  gsm: 350,
  sides: 2,
  quantity: 500,
  finishing: [],
  speed: 'standard',
};

describe('production estimate', () => {
  it('prices a rate-card spec with itemised lines', () => {
    const estimate = estimateProduction(spec, SAMPLE_RATE_CARD);
    expect(estimate.matched).toBe(true);
    // 500 × 9 KES = 4500 KES, plus 500 setup
    expect(estimate.productionCostCents).toBe(5000 * KES);
    expect(estimate.lines.some((l) => l.code === 'print')).toBe(true);
    expect(estimate.lines.some((l) => l.code === 'setup')).toBe(true);
  });

  it('applies finishing and respects its minimum', () => {
    const withFinishing = estimateProduction(
      { ...spec, finishing: ['lamination-matt', 'crease-fold'] },
      SAMPLE_RATE_CARD,
    );
    // lamination 500 × 3 = 1500; crease 500 × 2 = 1000
    expect(withFinishing.productionCostCents).toBe(5000 * KES + 1500 * KES + 1000 * KES);
  });

  it('applies the speed multiplier to production cost only', () => {
    const rush = estimateProduction({ ...spec, speed: 'faster' }, SAMPLE_RATE_CARD);
    expect(rush.productionCostCents).toBe(Math.round(5000 * KES * 1.75));
    expect(rush.lines.some((l) => l.code === 'speed')).toBe(true);
  });

  it('returns an explicit no-match instead of a zero price', () => {
    const estimate = estimateProduction({ ...spec, paperCode: 'silk' }, SAMPLE_RATE_CARD);
    expect(estimate.matched).toBe(false);
    expect(estimate.reason).toMatch(/does not publish a rate/);
  });

  it('rejects an invalid spec with field errors', () => {
    try {
      estimateProduction({ ...spec, quantity: 0 }, SAMPLE_RATE_CARD);
      throw new Error('expected a validation failure');
    } catch (error) {
      expect((error as { fields?: Record<string, string> }).fields?.quantity).toMatch(/quantity/i);
    }
  });

  it('rejects finishing the printer does not offer', () => {
    expect(() => estimateProduction({ ...spec, finishing: ['foil-blocking'] }, SAMPLE_RATE_CARD)).toThrowError(/not offered/);
  });

  it('shortens the lead time for rush tiers', () => {
    expect(leadTimeFor(spec, SAMPLE_RATE_CARD)).toBe(3);
    expect(leadTimeFor({ ...spec, speed: 'fastest' }, SAMPLE_RATE_CARD)).toBe(2);
  });
});

describe('price → split chain', () => {
  it('produces a balanced split from a rate-card estimate', () => {
    const estimate = estimateProduction(spec, SAMPLE_RATE_CARD);
    const split = validateMarkup({
      productionCostCents: estimate.productionCostCents,
      markupCents: 1200 * KES,
      policy: DEFAULT_FEE_POLICY,
    });
    expect(split.shopPayoutCents + split.managerPayoutCents + split.platformFeeCents).toBe(split.clientTotalCents);
    expect(split.clientTotalCents).toBe(estimate.productionCostCents + 1200 * KES);
  });
});
