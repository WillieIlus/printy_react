import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FEE_POLICY,
  DomainError,
  KES,
  computeSplit,
  formatKes,
  minimumMarkupCents,
  requireWholeKes,
  toWholeKes,
  validateMarkup,
} from '../src/money.js';

const split = (p: number, m: number, feeWaived = false) =>
  computeSplit({ productionCostCents: p * KES, markupCents: m * KES, feeWaived, policy: DEFAULT_FEE_POLICY });

describe('rounding', () => {
  it('rounds half up to whole shillings', () => {
    expect(toWholeKes(2500_50)).toBe(2501_00);
    expect(toWholeKes(2500_49)).toBe(2500_00);
    expect(toWholeKes(0)).toBe(0);
  });

  it('refuses a non-whole amount at the payment boundary', () => {
    expect(() => requireWholeKes(1234_56)).toThrow(DomainError);
    expect(requireWholeKes(1234_00)).toBe(1234_00);
  });

  it('formats KES with grouping', () => {
    expect(formatKes(4627_00)).toBe('KES 4,627');
    expect(formatKes(1851_00)).toBe('KES 1,851');
    expect(formatKes(123456_50)).toBe('KES 123,456.50');
    expect(formatKes(1234_56)).toBe('KES 1,234.56');
  });
});

describe('split — reproduces the legacy worked examples', () => {
  it('tier A: P 800, M 400', () => {
    const s = split(800, 400);
    expect([s.clientTotalCents, s.shopPayoutCents, s.managerPayoutCents, s.platformFeeCents]).toEqual([
      1200 * KES,
      800 * KES,
      240 * KES,
      160 * KES,
    ]);
    expect(s.tier).toBe('tier_a');
  });

  it('tier B: P 5000, M 2000', () => {
    const s = split(5000, 2000);
    expect([s.clientTotalCents, s.shopPayoutCents, s.managerPayoutCents, s.platformFeeCents]).toEqual([
      7000 * KES,
      5250 * KES,
      900 * KES,
      850 * KES,
    ]);
    expect(s.tier).toBe('tier_b');
  });

  it('tier C: P 20000, M 6000', () => {
    const s = split(20000, 6000);
    expect([s.clientTotalCents, s.shopPayoutCents, s.managerPayoutCents, s.platformFeeCents]).toEqual([
      26000 * KES,
      21600 * KES,
      2100 * KES,
      2300 * KES,
    ]);
  });

  it('fee waiver gives the manager everything above the shop payout', () => {
    const s = split(5000, 2000, true);
    expect(s.managerPayoutCents).toBe(1750 * KES);
    expect(s.platformFeeCents).toBe(0);
    expect(s.clientTotalCents).toBe(7000 * KES);
  });
});

describe('markup guardrails', () => {
  it('matches the documented minimum markups', () => {
    expect(minimumMarkupCents(800 * KES, DEFAULT_FEE_POLICY)).toBe(40 * KES);
    expect(minimumMarkupCents(5000 * KES, DEFAULT_FEE_POLICY)).toBe(455 * KES);
    expect(minimumMarkupCents(20000 * KES, DEFAULT_FEE_POLICY)).toBe(2462 * KES);
    expect(minimumMarkupCents(800 * KES, DEFAULT_FEE_POLICY, true)).toBe(40 * KES);
    expect(minimumMarkupCents(5000 * KES, DEFAULT_FEE_POLICY, true)).toBe(250 * KES);
    expect(minimumMarkupCents(20000 * KES, DEFAULT_FEE_POLICY, true)).toBe(1600 * KES);
  });

  it('rejects rather than clamps a markup below the floor', () => {
    expect(() => validateMarkup({ productionCostCents: 800 * KES, markupCents: 39 * KES, policy: DEFAULT_FEE_POLICY }))
      .toThrowError(/Markup must be at least/);
  });

  it('rejects a client price above the tier cap', () => {
    expect(() => validateMarkup({ productionCostCents: 800 * KES, markupCents: 1700 * KES, policy: DEFAULT_FEE_POLICY }))
      .toThrowError(/cannot exceed/);
  });

  it('never produces a negative fee for any allowed markup', () => {
    for (const production of [100, 999, 1000, 9999, 10000, 50000]) {
      const floor = minimumMarkupCents(production * KES, DEFAULT_FEE_POLICY);
      const s = split(production, floor / KES);
      expect(s.platformFeeCents).toBeGreaterThanOrEqual(0);
      expect(s.shopPayoutCents + s.managerPayoutCents + s.platformFeeCents).toBe(s.clientTotalCents);
    }
  });
});
