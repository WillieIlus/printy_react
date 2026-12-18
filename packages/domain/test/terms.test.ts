import { describe, expect, it } from 'vitest';
import { assertTermsBalanced, canonicalize, type AcceptedTerms } from '../src/terms.js';

const terms: AcceptedTerms = {
  order_reference: 'ORD-20261213-0001',
  quote_id: 'qt_1',
  quote_version: 2,
  currency: 'KES',
  total_cents: 462700,
  production_cost_cents: 380000,
  markup_cents: 82700,
  shop_payout_cents: 400000,
  manager_payout_cents: 37215,
  platform_fee_cents: 25485,
  fee_waived: false,
  policy_version: '2026-12-01',
  tier: 'tier_b',
  ready_by: '2026-12-18T00:00:00.000Z',
  spec: { product: 'Business cards', quantity: 500 },
  lines: [{ label: 'Printing', amount_cents: 380000 }],
  accepted_at: '2026-12-13T10:00:00.000Z',
};

describe('accepted terms', () => {
  it('canonicalises deterministically regardless of key order', () => {
    const a = canonicalize({ b: 1, a: 2, nested: { y: 1, x: 2 } });
    const b = canonicalize({ nested: { x: 2, y: 1 }, a: 2, b: 1 });
    expect(a).toBe(b);
  });

  it('balances', () => {
    expect(() => assertTermsBalanced(terms)).not.toThrow();
    expect(() => assertTermsBalanced({ ...terms, platform_fee_cents: 1 })).toThrow(/do not balance/);
  });
});
