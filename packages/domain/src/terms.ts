/**
 * Accepted terms.
 *
 * On acceptance the quote is snapshotted into a canonical JSON document and hashed. The hash
 * is the contract identifier: if anything in the terms changes, the hash changes, and the
 * order's totals can never be recomputed from mutable inputs (the legacy system got this
 * right with an immutable split; this generalises it to every accepted term).
 */
export interface AcceptedTerms {
  readonly order_reference: string;
  readonly quote_id: string;
  readonly quote_version: number;
  readonly currency: string;
  readonly total_cents: number;
  readonly production_cost_cents: number;
  readonly markup_cents: number;
  readonly shop_payout_cents: number;
  readonly manager_payout_cents: number;
  readonly platform_fee_cents: number;
  readonly fee_waived: boolean;
  readonly policy_version: string;
  readonly tier: string;
  readonly ready_by: string | null;
  readonly spec: Record<string, unknown>;
  readonly lines: readonly { label: string; amount_cents: number }[];
  readonly accepted_at: string;
}

/** Deterministic JSON: keys sorted at every level so the hash is stable. */
export function canonicalize(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalize(v)}`).join(',')}}`;
}

export function assertTermsBalanced(terms: AcceptedTerms): void {
  const sum = terms.shop_payout_cents + terms.manager_payout_cents + terms.platform_fee_cents;
  if (sum !== terms.total_cents) {
    throw new Error(`Accepted terms do not balance: ${sum} !== ${terms.total_cents}`);
  }
}
