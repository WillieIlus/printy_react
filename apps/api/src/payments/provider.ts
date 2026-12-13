import { createHmac } from 'node:crypto';
import { DomainError, canonicalize } from '@printy/domain';

export interface InitiateInput {
  amountCents: number;
  phone: string;
  reference: string;
  callbackUrl: string;
}

export interface InitiateResult {
  providerRef: string;
  status: 'pending' | 'rejected';
  message: string;
}

export interface ProviderEvidence {
  providerRef: string;
  amountCents: number | null;
  receipt: string | null;
  outcome: 'success' | 'failed' | 'cancelled' | 'wrong_amount' | 'unknown';
  raw: Record<string, unknown>;
}

export interface PaymentProvider {
  readonly name: string;
  readonly sandbox: boolean;
  initiate(input: InitiateInput): InitiateResult;
  /** Verifies signature over the canonical body and extracts evidence. */
  parseCallback(rawBody: unknown, signature: string | undefined): ProviderEvidence;
  sign(rawBody: Record<string, unknown>): string;
}

/**
 * Deterministic local provider.
 *
 * It exists so the whole journey can be exercised without a Safaricom account. It is not a
 * stand-in for M-Pesa: every callback is HMAC-signed, the API still verifies amounts and
 * references, and this provider refuses to construct in production (see env.ts).
 *
 * Scenarios are chosen by the caller (the UI's dev payment panel) so failure paths are
 * drivable by hand: success, failed, wrong_amount, cancelled.
 */
export class SimulatorProvider implements PaymentProvider {
  readonly name = 'simulator';
  readonly sandbox = true;

  constructor(private readonly secret: string) {}

  initiate(input: InitiateInput): InitiateResult {
    if (!input.phone.match(/^254\d{9}$/)) {
      return { providerRef: `SIM-REJECT-${Date.now()}`, status: 'rejected', message: 'Enter a valid Safaricom number' };
    }
    return {
      providerRef: `SIM-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
      status: 'pending',
      message: 'Check your phone and enter your M-Pesa PIN to approve the payment.',
    };
  }

  sign(rawBody: Record<string, unknown>): string {
    return createHmac('sha256', this.secret).update(canonicalize(rawBody)).digest('hex');
  }

  parseCallback(rawBody: unknown, signature: string | undefined): ProviderEvidence {
    if (!rawBody || typeof rawBody !== 'object') {
      throw new DomainError('invalid_callback', 'Malformed provider payload');
    }
    const body = rawBody as Record<string, unknown>;
    const expected = this.sign(body);
    if (!signature || signature.length !== expected.length) {
      throw new DomainError('invalid_signature', 'Callback signature missing or malformed');
    }
    // constant-time comparison
    let mismatch = 0;
    for (let i = 0; i < expected.length; i += 1) mismatch |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
    if (mismatch !== 0) throw new DomainError('invalid_signature', 'Callback signature did not match');

    const outcome = String(body.outcome ?? 'unknown') as ProviderEvidence['outcome'];
    return {
      providerRef: String(body.provider_ref ?? ''),
      amountCents: body.amount_cents === undefined || body.amount_cents === null ? null : Number(body.amount_cents),
      receipt: body.receipt ? String(body.receipt) : null,
      outcome,
      raw: body,
    };
  }
}

/**
 * Daraja adapter, written to the documented STK Push contract but **not verified** against a
 * live Safaricom account in this environment (no credentials, no public callback URL).
 * It refuses to construct without full configuration, so a misconfigured deployment fails at
 * boot instead of pretending to take payments.
 */
export class MpesaDarajaProvider implements PaymentProvider {
  readonly name = 'mpesa';
  readonly sandbox: boolean;

  constructor(
    private readonly config: {
      consumerKey: string;
      consumerSecret: string;
      shortcode: string;
      passkey: string;
      callbackUrl: string;
      baseUrl: string;
      sandbox: boolean;
    },
  ) {
    if (!config.consumerKey || !config.consumerSecret || !config.shortcode || !config.passkey) {
      throw new Error('M-Pesa is not configured: consumer key/secret, shortcode and passkey are required');
    }
    this.sandbox = config.sandbox;
  }

  initiate(_input: InitiateInput): InitiateResult {
    // A live implementation must: fetch an OAuth token, build the STK password from
    // shortcode+passkey+timestamp, POST /mpesa/stkpush/v1/processrequest, and store the
    // CheckoutRequestID it returns. That path is intentionally not faked here — enabling it
    // requires the operator to complete production gate G3 (docs/08).
    throw new Error(
      'Live M-Pesa initiation is not enabled in this build. Configure and verify Daraja first (gate G3).',
    );
  }

  sign(): string {
    throw new Error('Daraja does not sign callbacks; authenticity is enforced by the callback secret and IP allowlist');
  }

  parseCallback(): ProviderEvidence {
    throw new Error('Daraja callback parsing is not enabled in this build (gate G3)');
  }
}
