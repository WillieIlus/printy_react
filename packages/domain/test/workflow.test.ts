import { describe, expect, it } from 'vitest';
import {
  allowedActions,
  assertPaymentTransition,
  assertQuoteAcceptable,
  assertTransition,
  nextAction,
  payoutEligible,
  isVerified,
} from '../src/workflow.js';

describe('order transitions', () => {
  it('lets only the printer start production and only from assigned', () => {
    expect(allowedActions('assigned', 'printer')).toContain('start_production');
    expect(allowedActions('assigned', 'customer')).not.toContain('start_production');
    expect(allowedActions('ready_to_start', 'printer', { artworkApproved: true })).toContain('assignment_accepted');
    expect(allowedActions('ready_to_start', 'printer', { artworkApproved: false })).not.toContain('assignment_accepted');
  });

  it('blocks assignment acceptance without approved artwork', () => {
    expect(() => assertTransition('ready_to_start', 'assignment_accepted', 'printer', { artworkApproved: false }))
      .toThrowError(/Artwork must be approved/);
    expect(assertTransition('ready_to_start', 'assignment_accepted', 'printer', { artworkApproved: true }).to)
      .toBe('assigned');
  });

  it('does not let a customer dispatch or a manager complete', () => {
    expect(() => assertTransition('ready_for_dispatch', 'dispatch', 'customer')).toThrowError(/Only/);
    expect(() => assertTransition('dispatched', 'confirm_receipt', 'manager')).toThrowError(/Only customer/);
  });

  it('only ops can resolve a dispute', () => {
    expect(allowedActions('disputed', 'ops')).toEqual(['resolve_dispute', 'cancel']);
    expect(allowedActions('disputed', 'customer')).toEqual([]);
  });

  it('reports a next action for every non-terminal stage', () => {
    for (const stage of ['awaiting_payment', 'assigned', 'dispatched'] as const) {
      expect(nextAction(stage)).not.toBeNull();
    }
    expect(nextAction('completed')).toBeNull();
  });
});

describe('payout gate', () => {
  it('requires delivery confirmation before release', () => {
    expect(payoutEligible('dispatched', 'delivered')).toBe(false);
    expect(payoutEligible('delivered', 'delivered')).toBe(true);
    expect(payoutEligible('delivered', 'completed')).toBe(false);
    expect(payoutEligible('completed', 'completed')).toBe(true);
  });
});

describe('payment states', () => {
  it('treats only verified as paid', () => {
    expect(isVerified('verified')).toBe(true);
    expect(isVerified('awaiting_confirmation')).toBe(false);
    expect(isVerified('needs_review')).toBe(false);
  });

  it('does not allow a terminal state to move backwards', () => {
    expect(() => assertPaymentTransition('verified', 'awaiting_confirmation')).toThrow();
    expect(() => assertPaymentTransition('needs_review', 'verified')).not.toThrow();
  });
});

describe('quote acceptance guards', () => {
  const base = { status: 'sent' as const, version: 2, latestVersion: 2, expiresAt: '2030-01-01T00:00:00.000Z', now: new Date('2026-12-13T00:00:00.000Z') };

  it('accepts a live latest version', () => {
    expect(() => assertQuoteAcceptable(base)).not.toThrow();
  });

  it('rejects a superseded version', () => {
    expect(() => assertQuoteAcceptable({ ...base, version: 1 })).toThrowError(/replaced by a newer version/);
  });

  it('rejects an expired quote', () => {
    expect(() => assertQuoteAcceptable({ ...base, expiresAt: '2020-01-01T00:00:00.000Z' })).toThrowError(/expired/);
  });

  it('rejects a second acceptance', () => {
    expect(() => assertQuoteAcceptable({ ...base, status: 'accepted' })).toThrowError(/already been accepted/);
  });
});
