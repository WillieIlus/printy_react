/**
 * One HTTP client for the whole app.
 *
 * The browser only ever calls same-origin `/api` paths: in development Vite proxies them to
 * the API, so no CORS exemption, no absolute backend URL, and no token in localStorage.
 * The session is an HttpOnly cookie; the CSRF token travels in a header.
 */
export { formatKes } from '@printy/contracts';

let csrfToken: string | null = null;

export function setCsrfToken(token: string | null): void {
  csrfToken = token;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly fields: Record<string, string>;

  constructor(status: number, code: string, message: string, fields: Record<string, string> = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
  formData?: FormData;
  signal?: AbortSignal;
}

export async function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? (options.body || options.formData ? 'POST' : 'GET');
  const headers: Record<string, string> = { accept: 'application/json' };
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (method !== 'GET' && csrfToken) headers['x-csrf-token'] = csrfToken;

  const response = await fetch(`/api${path}`, {
    method,
    credentials: 'same-origin',
    headers,
    body: options.formData ?? (options.body === undefined ? undefined : JSON.stringify(options.body)),
    signal: options.signal,
  });

  if (response.status === 204) return undefined as T;
  const text = await response.text();
  const payload = text ? (JSON.parse(text) as unknown) : null;

  if (!response.ok) {
    const error = (payload as { error?: { code?: string; message?: string; fields?: Record<string, string> } } | null)?.error;
    throw new ApiError(
      response.status,
      error?.code ?? 'request_failed',
      error?.message ?? 'Something went wrong. Please try again.',
      error?.fields ?? {},
    );
  }
  return payload as T;
}

export interface Me {
  user: {
    id: string;
    role: 'customer' | 'manager' | 'printer' | 'ops';
    full_name: string;
    email: string;
    phone: string | null;
    email_verified: boolean;
    origin_manager_id: string | null;
  } | null;
  profile: Record<string, string> | null;
  csrf_token: string;
  payments_mode: 'simulator' | 'live' | 'disabled';
}

export interface RequestSummary {
  id: string;
  reference: string;
  status: string;
  product: string;
  quantity: number;
  created_at: string;
  delivery_location?: string;
  spec?: unknown;
  customer_first_name?: string;
  quote: null | {
    id: string;
    version: number;
    status: string;
    total_cents: number;
    expires_at: string;
    public_token?: string;
  };
  order: null | { id: string; reference: string; stage: string };
}

export interface OrderView {
  id: string;
  reference: string;
  stage: string;
  stage_label: string;
  payment_state: string;
  total_cents: number;
  currency: string;
  ready_by: string | null;
  revision: number;
  created_at: string;
  spec: { productCode: string; paperCode: string; gsm: number; sides: number; quantity: number; finishing: string[]; speed: string };
  artwork: { status: string; version: number | null };
  artwork_detail: { id: string; filename: string; status: string; review_note: string | null } | null;
  allowed_actions: string[];
  next_action: { audience: string; actor: string; label: string } | null;
  status_message: string;
  delivery_location: string;
  assigned: boolean;
  quote: { id: string; version: number; expires_at: string };
  assignment: null | { payout_cents?: number; status?: string; expires_at?: string };
  events: Array<{ id: string; type: string; to_state: string | null; created_at: string; metadata: Record<string, unknown> }>;
  terms?: Record<string, unknown> | null;
  messages?: Array<{ id: string; author_role: string; body: string; created_at: string }>;
}

export interface NotificationView {
  id: string;
  title: string;
  body: string;
  read_at: string | null;
  created_at: string;
}

export interface QuotePublic {
  quote_id: string;
  version: number;
  status: string;
  total_cents: number;
  currency: string;
  ready_by: string | null;
  expires_at: string;
  manager: { name: string; verified: boolean };
  request: { reference: string; product_code: string; quantity: number; spec: Record<string, unknown> };
  lines: Array<{ label: string; amount_cents: number }>;
  can_accept: boolean;
}

export interface QuoteView {
  id: string;
  version: number;
  status: string;
  total_cents: number;
  production_cost_cents?: number;
  markup_cents?: number;
  financials?: { shop_payout_cents: number; manager_payout_cents: number; platform_fee_cents: number; client_total_cents: number };
  lines: Array<{ label: string; amount_cents: number }>;
  expires_at: string;
  ready_by: string | null;
  manager?: { name: string; verified: boolean };
}

export const shortDate = (iso: string | null | undefined): string =>
  iso ? new Date(iso).toLocaleDateString('en-KE', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';

export const dateTime = (iso: string | null | undefined): string =>
  iso ? new Date(iso).toLocaleString('en-KE', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—';
