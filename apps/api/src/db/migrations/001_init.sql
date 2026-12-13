-- Printy schema v1.
-- Money is integer cents everywhere. Timestamps are ISO-8601 UTC text. Ids are ULIDs.
-- Invariants that matter are enforced by the database, not only by application code:
--   * quote_financials must sum to the client total (trigger)
--   * accepted order terms are immutable (trigger)
--   * one live assignment per order (partial unique index)
--   * provider references and payout attempts are unique (idempotency)

PRAGMA foreign_keys = ON;

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  email_normalized TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL,
  phone TEXT,
  role TEXT NOT NULL CHECK (role IN ('customer', 'manager', 'printer', 'ops')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  origin_manager_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  email_verified_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX users_role_idx ON users(role);
CREATE INDEX users_origin_manager_idx ON users(origin_manager_id);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  csrf_token TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  ip TEXT,
  user_agent TEXT
);
CREATE INDEX sessions_user_idx ON sessions(user_id);

CREATE TABLE email_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('verify_email', 'reset_password')),
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE manager_profiles (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  business_name TEXT NOT NULL,
  bio TEXT NOT NULL DEFAULT '',
  verification_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (verification_status IN ('pending', 'verified', 'rejected')),
  verified_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  verified_at TEXT,
  rejection_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE printer_profiles (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  shop_name TEXT NOT NULL,
  contact_phone TEXT NOT NULL DEFAULT '',
  max_sheet_width_mm INTEGER NOT NULL DEFAULT 0,
  max_sheet_height_mm INTEGER NOT NULL DEFAULT 0,
  min_gsm INTEGER NOT NULL DEFAULT 0,
  max_gsm INTEGER NOT NULL DEFAULT 0,
  finishing_codes TEXT NOT NULL DEFAULT '[]',
  live_status TEXT NOT NULL DEFAULT 'draft' CHECK (live_status IN ('draft', 'live', 'paused')),
  verification_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (verification_status IN ('pending', 'verified', 'rejected')),
  verified_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  verified_at TEXT,
  rejection_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE rate_cards (
  id TEXT PRIMARY KEY,
  printer_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  created_at TEXT NOT NULL,
  published_at TEXT,
  UNIQUE (printer_id, version)
);
CREATE UNIQUE INDEX rate_cards_one_published ON rate_cards(printer_id) WHERE status = 'published';

CREATE TABLE rate_card_entries (
  id TEXT PRIMARY KEY,
  rate_card_id TEXT NOT NULL REFERENCES rate_cards(id) ON DELETE CASCADE,
  product_code TEXT NOT NULL,
  paper_code TEXT NOT NULL,
  gsm INTEGER NOT NULL,
  sides INTEGER NOT NULL CHECK (sides IN (1, 2)),
  unit_cost_cents INTEGER NOT NULL CHECK (unit_cost_cents >= 0),
  minimum_cents INTEGER NOT NULL DEFAULT 0 CHECK (minimum_cents >= 0),
  setup_cents INTEGER NOT NULL DEFAULT 0 CHECK (setup_cents >= 0),
  lead_days INTEGER NOT NULL DEFAULT 3 CHECK (lead_days >= 0),
  UNIQUE (rate_card_id, product_code, paper_code, gsm, sides)
);

CREATE TABLE finishing_rates (
  id TEXT PRIMARY KEY,
  rate_card_id TEXT NOT NULL REFERENCES rate_cards(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  label TEXT NOT NULL,
  basis TEXT NOT NULL CHECK (basis IN ('per_unit', 'flat')),
  unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents >= 0),
  minimum_cents INTEGER NOT NULL DEFAULT 0 CHECK (minimum_cents >= 0),
  UNIQUE (rate_card_id, code)
);

CREATE TABLE speed_offers (
  rate_card_id TEXT NOT NULL REFERENCES rate_cards(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  multiplier_per_mille INTEGER NOT NULL CHECK (multiplier_per_mille >= 1000),
  PRIMARY KEY (rate_card_id, code)
);

CREATE TABLE fee_policies (
  id TEXT PRIMARY KEY,
  version TEXT NOT NULL UNIQUE,
  tiers_json TEXT NOT NULL,
  min_markup_multiple REAL NOT NULL,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE requests (
  id TEXT PRIMARY KEY,
  reference TEXT NOT NULL UNIQUE,
  customer_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  manager_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_by_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'submitted'
    CHECK (status IN ('submitted', 'assigned', 'quoted', 'accepted', 'declined', 'cancelled', 'expired')),
  product_code TEXT NOT NULL,
  spec_json TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  target_date TEXT,
  delivery_location TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  utm_source TEXT,
  utm_medium TEXT,
  utm_campaign TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX requests_customer_idx ON requests(customer_id, status);
CREATE INDEX requests_manager_idx ON requests(manager_id, status);

CREATE TABLE quotes (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
  manager_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  printer_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft', 'sent', 'superseded', 'accepted', 'declined', 'expired')),
  production_cost_cents INTEGER NOT NULL CHECK (production_cost_cents > 0),
  markup_cents INTEGER NOT NULL CHECK (markup_cents >= 0),
  client_total_cents INTEGER NOT NULL CHECK (client_total_cents > 0),
  currency TEXT NOT NULL DEFAULT 'KES',
  ready_by TEXT,
  expires_at TEXT NOT NULL,
  policy_version TEXT NOT NULL,
  tier TEXT NOT NULL,
  fee_waived INTEGER NOT NULL DEFAULT 0,
  superseded_by_id TEXT REFERENCES quotes(id) ON DELETE SET NULL,
  change_requested_at TEXT,
  change_request_note TEXT,
  created_at TEXT NOT NULL,
  sent_at TEXT,
  UNIQUE (request_id, version)
);
CREATE INDEX quotes_request_idx ON quotes(request_id, status);
CREATE INDEX quotes_manager_idx ON quotes(manager_id, status);

CREATE TABLE quote_lines (
  id TEXT PRIMARY KEY,
  quote_id TEXT NOT NULL REFERENCES quotes(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  label TEXT NOT NULL,
  quantity INTEGER NOT NULL DEFAULT 1,
  unit_price_cents INTEGER NOT NULL DEFAULT 0,
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  position INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX quote_lines_quote_idx ON quote_lines(quote_id, position);

CREATE TABLE quote_financials (
  quote_id TEXT PRIMARY KEY REFERENCES quotes(id) ON DELETE CASCADE,
  shop_payout_cents INTEGER NOT NULL CHECK (shop_payout_cents >= 0),
  manager_payout_cents INTEGER NOT NULL CHECK (manager_payout_cents >= 0),
  platform_fee_cents INTEGER NOT NULL CHECK (platform_fee_cents >= 0),
  client_total_cents INTEGER NOT NULL CHECK (client_total_cents > 0),
  fee_waived INTEGER NOT NULL DEFAULT 0,
  policy_version TEXT NOT NULL,
  tier TEXT NOT NULL,
  locked_at TEXT
);

CREATE TRIGGER quote_financials_balance_insert
BEFORE INSERT ON quote_financials
WHEN NEW.shop_payout_cents + NEW.manager_payout_cents + NEW.platform_fee_cents <> NEW.client_total_cents
BEGIN
  SELECT RAISE(ABORT, 'quote_financials components must sum to the client total');
END;

CREATE TRIGGER quote_financials_balance_update
BEFORE UPDATE ON quote_financials
WHEN NEW.shop_payout_cents + NEW.manager_payout_cents + NEW.platform_fee_cents <> NEW.client_total_cents
BEGIN
  SELECT RAISE(ABORT, 'quote_financials components must sum to the client total');
END;

CREATE TABLE orders (
  id TEXT PRIMARY KEY,
  reference TEXT NOT NULL UNIQUE,
  request_id TEXT NOT NULL REFERENCES requests(id) ON DELETE RESTRICT,
  quote_id TEXT NOT NULL UNIQUE REFERENCES quotes(id) ON DELETE RESTRICT,
  customer_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  manager_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  printer_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  stage TEXT NOT NULL CHECK (stage IN (
    'awaiting_payment', 'awaiting_artwork', 'ready_to_start', 'assigned', 'in_production',
    'finishing', 'quality_check', 'ready_for_dispatch', 'dispatched', 'delivered',
    'completed', 'cancelled', 'disputed'
  )),
  payment_state TEXT NOT NULL DEFAULT 'not_started' CHECK (payment_state IN (
    'not_started', 'awaiting_confirmation', 'verified', 'failed', 'cancelled', 'expired', 'needs_review'
  )),
  total_cents INTEGER NOT NULL CHECK (total_cents > 0),
  currency TEXT NOT NULL DEFAULT 'KES',
  ready_by TEXT,
  delivery_location TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0,
  artwork_waived INTEGER NOT NULL DEFAULT 0,
  handover_code_hash TEXT,
  handover_code_salt TEXT,
  handover_attempts INTEGER NOT NULL DEFAULT 0,
  dispatched_at TEXT,
  delivered_at TEXT,
  completed_at TEXT,
  cancelled_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX orders_customer_idx ON orders(customer_id, stage);
CREATE INDEX orders_manager_idx ON orders(manager_id, stage);
CREATE INDEX orders_printer_idx ON orders(printer_id, stage);

CREATE TABLE order_terms (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
  quote_id TEXT NOT NULL REFERENCES quotes(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL,
  total_cents INTEGER NOT NULL,
  hash TEXT NOT NULL UNIQUE,
  snapshot_json TEXT NOT NULL,
  accepted_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  accepted_at TEXT NOT NULL
);

CREATE TRIGGER order_terms_immutable_update
BEFORE UPDATE ON order_terms
BEGIN
  SELECT RAISE(ABORT, 'accepted terms are immutable');
END;

CREATE TRIGGER order_terms_immutable_delete
BEFORE DELETE ON order_terms
BEGIN
  SELECT RAISE(ABORT, 'accepted terms are immutable');
END;

CREATE TABLE payments (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  quote_id TEXT NOT NULL REFERENCES quotes(id) ON DELETE RESTRICT,
  customer_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  currency TEXT NOT NULL DEFAULT 'KES',
  state TEXT NOT NULL DEFAULT 'not_started' CHECK (state IN (
    'not_started', 'awaiting_confirmation', 'verified', 'failed', 'cancelled', 'expired', 'needs_review'
  )),
  provider TEXT NOT NULL DEFAULT 'simulator',
  provider_ref TEXT UNIQUE,
  receipt TEXT,
  idempotency_key TEXT UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  verified_at TEXT
);
CREATE INDEX payments_order_idx ON payments(order_id);
CREATE INDEX payments_state_idx ON payments(state);

CREATE TABLE payment_attempts (
  id TEXT PRIMARY KEY,
  payment_id TEXT NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK (state IN (
    'created', 'initiated', 'pending', 'verified', 'failed', 'expired', 'needs_review'
  )),
  provider_ref TEXT NOT NULL UNIQUE,
  phone TEXT NOT NULL,
  expected_amount_cents INTEGER NOT NULL,
  initiated_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX payment_attempts_payment_idx ON payment_attempts(payment_id);

CREATE TABLE payment_evidence (
  id TEXT PRIMARY KEY,
  attempt_id TEXT NOT NULL REFERENCES payment_attempts(id) ON DELETE CASCADE,
  provider_ref TEXT NOT NULL,
  kind TEXT NOT NULL,
  amount_cents INTEGER,
  receipt TEXT,
  signature_valid INTEGER NOT NULL DEFAULT 0,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX payment_evidence_attempt_idx ON payment_evidence(attempt_id);

CREATE TABLE assignments (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  printer_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  status TEXT NOT NULL CHECK (status IN (
    'offered', 'accepted', 'in_progress', 'completed', 'declined', 'expired', 'withdrawn', 'cancelled'
  )),
  payout_cents INTEGER NOT NULL CHECK (payout_cents >= 0),
  expires_at TEXT NOT NULL,
  accepted_at TEXT,
  declined_at TEXT,
  decline_reason TEXT,
  revision INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX assignments_one_live ON assignments(order_id)
  WHERE status IN ('offered', 'accepted', 'in_progress');
CREATE INDEX assignments_printer_idx ON assignments(printer_id, status);

CREATE TABLE artwork_files (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  uploader_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL,
  filename TEXT NOT NULL,
  storage_key TEXT NOT NULL UNIQUE,
  mime TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
  sha256 TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN (
    'quarantined', 'pending_review', 'approved', 'changes_requested', 'rejected', 'superseded'
  )),
  scan_status TEXT NOT NULL DEFAULT 'unscanned' CHECK (scan_status IN ('unscanned', 'clean', 'infected', 'skipped')),
  review_note TEXT,
  reviewed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (order_id, version)
);

CREATE TABLE events (
  id TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  type TEXT NOT NULL,
  actor_id TEXT,
  actor_role TEXT NOT NULL,
  from_state TEXT,
  to_state TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX events_entity_idx ON events(entity_type, entity_id, created_at);

CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  request_id TEXT REFERENCES requests(id) ON DELETE CASCADE,
  order_id TEXT REFERENCES orders(id) ON DELETE CASCADE,
  author_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  author_role TEXT NOT NULL,
  body TEXT NOT NULL CHECK (length(body) > 0 AND length(body) <= 4000),
  created_at TEXT NOT NULL
);
CREATE INDEX messages_request_idx ON messages(request_id, created_at);
CREATE INDEX messages_order_idx ON messages(order_id, created_at);

CREATE TABLE disputes (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  opened_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  opener_role TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reviewing', 'resolved', 'rejected')),
  resolution TEXT,
  decided_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  decided_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE payouts (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  party TEXT NOT NULL CHECK (party IN ('manager', 'printer')),
  party_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  status TEXT NOT NULL DEFAULT 'due' CHECK (status IN ('due', 'releasing', 'paid', 'failed', 'held', 'cancelled')),
  released_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  released_at TEXT,
  attempt_no INTEGER NOT NULL DEFAULT 1,
  failure_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (order_id, party, attempt_no)
);
CREATE INDEX payouts_party_idx ON payouts(party_user_id, status);

CREATE TABLE notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  template_key TEXT NOT NULL,
  params_json TEXT NOT NULL DEFAULT '{}',
  read_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX notifications_user_idx ON notifications(user_id, read_at);

CREATE TABLE outbox (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL,
  processed_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX outbox_pending_idx ON outbox(processed_at, next_attempt_at);

CREATE TABLE audit_log (
  id TEXT PRIMARY KEY,
  actor_id TEXT,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  reason TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX audit_log_entity_idx ON audit_log(entity_type, entity_id);
CREATE INDEX audit_log_actor_idx ON audit_log(actor_id, created_at);

CREATE TABLE idempotency_keys (
  key TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response_json TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
