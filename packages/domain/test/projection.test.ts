import { describe, expect, it } from 'vitest';
import { FORBIDDEN_FIELDS, assertNoForbiddenFields, presentOrder, type OrderRow } from '../src/projection.js';

const row: OrderRow = {
  id: 'ord_1',
  reference: 'ORD-20261213-0001',
  request_id: 'req_1',
  quote_id: 'qt_1',
  customer_id: 'usr_customer',
  manager_id: 'usr_manager',
  printer_id: 'usr_printer',
  stage: 'assigned',
  payment_state: 'verified',
  total_cents: 462700,
  currency: 'KES',
  ready_by: '2026-12-18T00:00:00.000Z',
  revision: 3,
  created_at: '2026-12-13T09:00:00.000Z',
  spec: { product: 'Business cards', quantity: 500 },
  delivery_location: 'Westlands, Nairobi',
  artwork_status: 'approved',
  artwork_version: 1,
  assignment_status: 'accepted',
  payout_cents: 380000,
  customer_first_name: 'Zawadi',
  customer_full_name: 'Zawadi Mwangi',
  customer_phone: '+254712000111',
  customer_email: 'zawadi@example.test',
  printer_display: 'Secret Press Ltd',
  handover_code_hash: 'hash',
  handover_attempts: 0,
  production_cost_cents: 380000,
  manager_payout_cents: 33000,
} as OrderRow;

describe('customer projection', () => {
  const payload = presentOrder(row, { audience: 'customer', paymentVerified: true });

  it('contains no shop identity or internal money', () => {
    expect(() => assertNoForbiddenFields(payload, 'customer')).not.toThrow();
    const blob = JSON.stringify(payload);
    expect(blob).not.toContain('Secret Press');
    expect(blob).not.toContain('production_cost');
    expect(blob).not.toContain('platform_fee');
    expect(payload).not.toHaveProperty('printer_id');
  });

  it('shows the price the customer pays and a next action', () => {
    expect(payload.total_cents).toBe(462700);
    expect(payload.stage_label).toBe('Printer confirmed');
    expect(payload.next_action).toBeTruthy();
  });
});

describe('printer projection', () => {
  const payload = presentOrder(row, { audience: 'printer' });

  it('contains no customer contact and no retail total', () => {
    expect(() => assertNoForbiddenFields(payload, 'printer')).not.toThrow();
    const blob = JSON.stringify(payload);
    expect(blob).not.toContain('Zawadi');
    expect(blob).not.toContain('254712000111');
    expect(blob).not.toContain('462700');
  });

  it('shows the payout they will receive', () => {
    expect(payload.payout_cents).toBe(380000);
  });
});

describe('manager projection', () => {
  it('hides contact details before payment unless the manager originated the client', () => {
    const before = presentOrder(row, { audience: 'manager', paymentVerified: false, isOriginManager: false });
    expect((before.customer as Record<string, unknown>).phone).toBeNull();
    expect((before.customer as Record<string, unknown>).first_name).toBe('Zawadi');
    const origin = presentOrder(row, { audience: 'manager', paymentVerified: false, isOriginManager: true });
    expect((origin.customer as Record<string, unknown>).phone).toBe('+254712000111');
  });

  it('never shows the platform fee', () => {
    const payload = presentOrder(row, { audience: 'manager' });
    expect(() => assertNoForbiddenFields(payload, 'manager')).not.toThrow();
    expect(JSON.stringify(payload)).not.toContain('platform_fee');
  });
});

describe('policy table', () => {
  it('forbids shop identity for customers and retail totals for printers', () => {
    expect(FORBIDDEN_FIELDS.customer).toContain('shop_name');
    expect(FORBIDDEN_FIELDS.printer).toContain('total_cents');
  });
});
