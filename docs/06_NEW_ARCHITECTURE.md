# 06 — New Architecture

---

## 1. Technology decisions

The constraint is React + TypeScript + Yarn for the frontend. Everything else is chosen
from requirements, not familiarity.

| Layer | Choice | Why | Rejected alternatives |
| --- | --- | --- | --- |
| Frontend | React 19 + TypeScript 5.9 + Vite 7, `react-router-dom` 7 | Required stack; Vite gives a small, fast build with route-level code splitting | Next.js (server rendering adds a second runtime for an app that is authenticated and mostly client-data-driven), Nuxt (the thing we are replacing) |
| Styling | Hand-authored CSS with design tokens | Zero build plugins, full control of focus/contrast/responsive behaviour, tiny output | Tailwind (a second config surface and a class soup in a 5k-line app), component library (bundle weight, generic look) |
| API | Node 22 + Fastify 5 + TypeScript | Same language and type system as the UI, one toolchain, one lockfile; Fastify's schema-first route handling and `inject()` make API tests fast and hermetic | Django/DRF (the legacy stack; carrying Python adds a second toolchain for no domain benefit), NestJS (decorator/DI overhead for a modular monolith), Go (different language from the contract layer) |
| Domain layer | `packages/domain` — pure TypeScript, no I/O | Money, pricing, state machines and projections are testable without a server | Logic in route handlers (untestable, drifts) |
| Contracts | `packages/contracts` — Zod schemas shared by API and web | One definition of every request/response; parse-on-boundary, inferred types | Hand-written duplicated types, OpenAPI codegen (extra build step, weaker runtime validation) |
| Database | SQLite (WAL) via `better-sqlite3`, single file, own SQL migrations | One transactional datastore; synchronous driver gives real `BEGIN IMMEDIATE` transactions and deterministic tests; zero infrastructure | PostgreSQL (**production target**, unavailable in this environment — see §9), Prisma (heavy generator, migration friction), TypeORM (implicit behaviour) |
| Auth | Server-side sessions in a table + HttpOnly `SameSite=Lax` cookie + double-submit CSRF header | Same-origin SPA does not need JWT; revocation is a row delete; no token in JS | JWT access/refresh (the legacy choice; rotation races, blacklist table, XSS exfiltration surface) |
| Passwords | `scrypt` via `node:crypto` | No native dependency, memory-hard, standard | bcrypt/argon2 native modules (build risk), PBKDF2 (weaker for the same cost) |
| Files | Private directory outside the web root; authorised streaming; SHA-256; magic-byte sniffing; quarantine state | No public URLs, no direct static serving | S3 (**production option**, no credentials here), base64 in DB (bad) |
| Background | In-process worker loop + durable DB outbox and job rows | No queue infrastructure justified at this scale; crashes recover because state is in the DB | Redis/BullMQ (extra service), Cron-only (no retries/backoff) |
| Tests | Vitest (unit + API via Fastify `inject`), Testing Library + jsdom (web) | One runner, no browser dependency, fast | Playwright (not installable reliably here; documented) |
| CI | GitHub Actions: install → migrate → typecheck → test → build → seed smoke | Reproducible, no secrets | — |

**Deliberately absent:** microservices, message broker, cache layer, GraphQL, ORM,
containerisation, search engine, feature-flag service. Each would add an operational surface
that this product's load does not justify.

---

## 2. Repository layout

```
printy_react/
├── apps/
│   ├── api/                 Fastify HTTP API, workers, migrations, seed, tests
│   │   ├── src/
│   │   │   ├── server.ts    composition root (testable, no side effects on import)
│   │   │   ├── app.ts       route registration
│   │   │   ├── db/          connection, migrations runner, SQL migrations, repositories
│   │   │   ├── auth/        sessions, passwords, CSRF, role guards
│   │   │   ├── domain/      pricing, money, state machines, projections, references
│   │   │   ├── routes/      one module per resource/audience
│   │   │   ├── payments/    provider adapter, simulator, verification, reconciliation
│   │   │   ├── files/       storage, validation, scanning hook
│   │   │   ├── workers/     outbox dispatcher, expiry sweeps, reconciliation
│   │   │   └── notifications/ templates rendered per audience
│   │   └── test/            integration tests per capability
│   └── web/                 React SPA
│       ├── src/
│       │   ├── app/         router, providers, layout
│       │   ├── api/         typed client + hooks (dedupe, abort, retry)
│       │   ├── features/    auth, request, quote, order, artwork, manager, printer, ops
│       │   ├── ui/          primitives (Button, Field, Alert, Table, Skeleton…)
│       │   └── styles/      tokens + base CSS
│       └── test/
├── packages/
│   ├── domain/              pure money/pricing/state/projection logic (+ unit tests)
│   └── contracts/           Zod schemas and inferred types (+ contract tests)
├── docs/                    this review set, runbook, ADRs
├── scripts/                 seed, demo data, bench, verify
└── .github/workflows/ci.yml
```

The API is a modular monolith: one process, one database, modules talk through
repositories and domain functions, never through HTTP.

---

## 3. Domain model

Nine aggregates. Each owns its invariants; cross-aggregate effects are explicit domain
events written in the same transaction.

```
User ──< Session
User(role=manager) ── ManagerProfile ──< Quote
User(role=printer) ── PrinterProfile ──< RateCard ──< RateCardEntry
Request ──< Quote ──< QuoteLine
               └── QuoteFinancial (1:1, immutable after send)
Request|Quote ──< ArtworkFile (versions)
Quote ──(accept)── OrderTerms (immutable, hashed)
Quote ──(accept)── Payment ──< PaymentAttempt ──< PaymentEvidence
Order ──< Assignment ──< Event
Order ──< Payout
Order ──< Dispute
Event (append-only, all aggregates)
Outbox / Notification / AuditLog / IdempotencyKey (platform)
```

### 3.1 Money representation

All money is **integer minor units** (`*_cents`, KES cents). No floats, no Decimals in the
API or DB. Reasons:

- Exactness by construction; no rounding drift between layers.
- M-Pesa requires whole shillings: the payment boundary asserts `amount_cents % 100 === 0`
  and fails closed otherwise.
- The polymorphic "round once" rule becomes a single function (`toWholeKes`) applied at one
  boundary instead of a convention spread over call sites.

The split (`packages/domain/src/money.ts`):

```ts
clientTotal   = productionCost + markup
shopPayout    = wholeKes(productionCost × tier.shopFloorMultiple)
managerPayout = feeWaived ? max(clientTotal − shopPayout, 0)
                          : min(markup, wholeKes(markup × tier.managerCommissionCap))
platformFee   = wholeKes(clientTotal − shopPayout − managerPayout)   // residual
assert shopPayout + managerPayout + platformFee === clientTotal
assert platformFee >= 0
```

Two independent guards: a runtime assertion in the domain function and a SQL `CHECK`
constraint on `quote_financials`, so a bad split cannot be written even by hand.

### 3.2 Pricing pipeline (single path)

```
spec ─▶ rate card match ─▶ base production cost   (paper + print + finishing + setup)
     ─▶ quantity breaks ─▶ speed multiplier (production side only)
     ─▶ productionCost
manager markup (validated against policy floors/caps)
     ─▶ split (shop payout, manager payout, residual fee)
     ─▶ clientTotal, readyBy (date arithmetic in Africa/Nairobi)
```

One module. Preview, quote creation and shop view all call it; the number a manager sees is
the number stored. No second calculator for "public estimates" — the public estimator calls
the same function with a synthetic floor policy and returns a **range**, because a rate card
cannot price bespoke specs.

### 3.3 State machines as data

`packages/domain/src/workflow.ts` exports, per aggregate, an explicit table:

```ts
ORDER_TRANSITIONS: Record<OrderStage, { to: OrderStage; actor: ActorRole; guard: GuardName }[]>
```

The server evaluates the table; the UI fetches `allowed_actions` from the API and renders
them. There is **no status mapping in the frontend** — the legacy's central defect.

Illegal transition → `409` with `{ code: "invalid_transition", current, allowed_actions }`.
Every transition writes an `events` row (from, to, actor, role, reason, revision) in the same
transaction, and returns the new `revision`.

### 3.4 Projections

`apps/api/src/domain/projection.ts` holds one table per resource:

```ts
const QUOTE_FIELDS = {
  customer: [...public fields..., 'client_total_cents', 'expires_at', 'version'],
  manager:  [...customer fields..., 'production_cost_cents', 'markup_cents',
             'manager_payout_cents', 'printer_id'],   // no platform fee, no shop uplift
  printer:  [...spec fields only, 'payout_cents'],
  ops:      'all',
}
```

A single `present(resource, audience, row)` function is the only way a row reaches a
response. Tests assert forbidden keys are *absent* for every audience, and a route-walking
test asserts every route handler calls `present`.

---

## 4. Database design

SQLite with `PRAGMA journal_mode=WAL`, `foreign_keys=ON`, `busy_timeout=5000`. All
timestamps are ISO-8601 UTC text; all money is integer cents; all ids are ULIDs (sortable,
no enumeration).

**Core tables** (full DDL in `apps/api/src/db/migrations/001_init.sql`):

| Table | Key columns | Notes |
| --- | --- | --- |
| `users` | `id, email_normalized UNIQUE, password_hash, role, status, email_verified_at` | role ∈ customer/manager/printer/ops |
| `sessions` | `token_hash UNIQUE, user_id, csrf_token, expires_at, revoked_at` | server-side revocation |
| `email_tokens` | `token_hash UNIQUE, purpose, expires_at, used_at` | verification + reset, single-use |
| `manager_profiles` | `user_id PK, business_name, verification_status, verified_by, verified_at` | |
| `printer_profiles` | `user_id PK, shop_name, capabilities_json, live_status, verification_status` | capabilities: max sheet, min GSM, finishing codes |
| `rate_cards` | `id, printer_id, version, status(draft/published), published_at` | one published per printer |
| `rate_card_entries` | `rate_card_id, product_code, paper_code, gsm, sides, unit_cost_cents, minimum_cents, setup_cents, lead_days` | |
| `finishing_rates` | `rate_card_id, code, basis(per_unit|flat), unit_price_cents, minimum_cents` | |
| `requests` | `id, reference UNIQUE, customer_id, manager_id, status, spec_json, quantity, target_date, delivery_location, utm_*` | |
| `quotes` | `id, request_id, manager_id, printer_id, version, status, production_cost_cents, markup_cents, client_total_cents, ready_by, expires_at, policy_version_id, superseded_by_id` | `UNIQUE(request_id, version)` |
| `quote_lines` | `quote_id, label, quantity, unit_price_cents, amount_cents` | |
| `quote_financials` | `quote_id PK, shop_payout_cents, manager_payout_cents, platform_fee_cents, fee_waived, policy_version_id, locked_at` | `CHECK (shop+manager+fee = client total)` via trigger |
| `order_terms` | `id, order_id UNIQUE, quote_id, version, total_cents, snapshot_json, hash UNIQUE, accepted_at, accepted_by` | write-once |
| `payments` | `id, quote_id, customer_id, amount_cents, status, provider, idempotency_key UNIQUE` | one live payment per quote |
| `payment_attempts` | `id, payment_id, status, provider_ref UNIQUE, phone, initiated_at, expires_at` | |
| `payment_evidence` | `id, attempt_id, kind, provider_ref, amount_cents, receipt, signature_valid, payload_json` | raw provider truth |
| `orders` | `id, reference UNIQUE, request_id, quote_id, customer_id, manager_id, printer_id, stage, payment_status, total_cents, revision, handover_code_hash, handover_attempts, ready_by` | `revision` = optimistic concurrency |
| `assignments` | `id, order_id, printer_id, status, payout_cents, revision, decline_reason` | `UNIQUE(order_id) WHERE status IN ('offered','accepted','in_progress')` |
| `artwork_files` | `id, order_id, version, filename, storage_key, mime, size_bytes, sha256, status, scan_status` | `UNIQUE(order_id, version)` |
| `events` | `id, entity_type, entity_id, type, actor_id, actor_role, from_state, to_state, metadata_json, created_at` | append-only |
| `messages` | `id, request_id, order_id, author_id, author_role, body` | |
| `disputes` | `id, order_id, opened_by, reason, status, decision, decided_by` | |
| `payouts` | `id, order_id, party, party_user_id, amount_cents, status, released_by, attempt_no, failure_reason` | `UNIQUE(order_id, party, attempt_no)` |
| `fee_policy_versions` | `id, version UNIQUE, tiers_json, min_markup_multiple, max_client_multiple, effective_from, created_by` | immutable rows |
| `notifications` | `id, user_id, template_key, params_json, read_at` | rendered at read |
| `outbox` | `id, kind, payload_json, attempts, next_attempt_at, processed_at, last_error` | durable async |
| `audit_log` | `id, actor_id, action, entity_type, entity_id, reason, metadata_json` | ops actions |
| `idempotency_keys` | `key UNIQUE, user_id, endpoint, request_hash, response_json, status_code` | retry safety |
| `settings` | `key PK, value_json` | release gate, expiry windows |

Indexes: `orders(customer_id, stage)`, `orders(manager_id, stage)`,
`orders(printer_id, stage)`, `assignments(printer_id, status)`, `quotes(request_id, status)`,
`events(entity_type, entity_id, created_at)`, `notifications(user_id, read_at)`,
`outbox(processed_at, next_attempt_at)`.

**Why not PostgreSQL now.** The production target is PostgreSQL; the domain layer and SQL
are written to be portable (no SQLite-specific types in business queries beyond `json` and
`RETURNING`, both of which PostgreSQL supports). This environment has no PostgreSQL server
and no package installation rights for one, so the honest choice is to build and test on
SQLite and document the migration path and its verification gates rather than claim a
database I could not run. See §9 and `08` gate G2.

---

## 5. Transaction boundaries

Every write path is a single transaction. Concurrency uses SQLite's `BEGIN IMMEDIATE` plus
row-level revision checks; nothing relies on read-then-write without a lock.

| Operation | Transaction contents | Concurrency control |
| --- | --- | --- |
| Submit request | insert request + event | `idempotency_keys` on client-supplied key |
| Send quote | insert quote version, lines, financials (asserted), event, outbox | `UNIQUE(request_id, version)`; supersede previous in same tx |
| Accept quote | immediate tx: validate version/expiry, mark quote accepted + supersede siblings, insert order (stage `awaiting_payment`) + order_terms + payment + event + outbox | `orders.quote_id UNIQUE`; `expected_version` in body |
| Verify payment | insert evidence, update attempt + payment, move order to `awaiting_artwork` (or `ready_to_start` if artwork already approved), event, outbox | `payment_attempts.provider_ref UNIQUE`; payment status check inside tx |
| Offer assignment | insert offer + event + outbox | partial unique index for live assignment |
| Advance stage | update order `revision = revision + 1`, insert event, outbox | `WHERE revision = :expected`; 0 rows → 409 |
| Upload artwork | write file to disk, then insert row; mark previous version superseded | `UNIQUE(order_id, version)`; fsync before commit |
| Dispatch | update stage, store handover hash, event | revision check |
| Confirm delivery | verify code (hmac compare), increment attempts or complete order, event | attempt counter incremented in tx; lock after 5 |
| Release payouts | insert payout rows from frozen terms, update order payment_status, audit | `UNIQUE(order_id, party, attempt_no)`; requires stage delivered/completed |

Read paths never mutate. Side effects outside the DB (email, file writes) go through the
outbox or are ordered before commit with a compensating cleanup (file writes).

---

## 6. Role-specific data views

The API is audience-shaped, not role-shaped in the UI:

```
GET /api/customer/orders/:id     → customer projection
GET /api/manager/orders/:id      → manager projection
GET /api/printer/assignments/:id → printer projection
GET /api/ops/orders/:id          → ops projection
```

Each route declares its audience; the handler fetches the aggregate with a scope check
(`customer_id = me`, `manager_id = me`, `printer_id = me`, ops), then calls
`present(row, audience)`.

Scope checks are one helper per aggregate (`canCustomerViewOrder`, `canPrinterViewAssignment`,
…), each with a table-driven test. No route serialises a raw row.

Files inherit the same audience rule: a download is authorised by *relationship to the
order*, not by guessing an id, and printers only get files whose status is `approved`.

---

## 7. Payments, verification and reconciliation

### 7.1 Provider abstraction

```ts
interface PaymentProvider {
  initiate(input: { amountCents; phone; reference; callbackUrl }): Promise<{ providerRef; status }>
  parseCallback(raw: unknown, headers: Headers): Evidence | InvalidEvidence
  query(providerRef): Promise<Evidence | null>   // used by reconciliation
}
```

Two implementations:

- `MpesaDarajaProvider` — a real adapter written against Daraja's documented STK contract.
  **Unverified in this environment**: no credentials, no public callback URL. It is wired but
  refuses to start in production unless `PAYMENTS_MODE=live` **and** all credentials plus
  `MPESA_CALLBACK_SECRET` are present, and it is marked `unverified` in the runbook.
- `SimulatorProvider` — deterministic local provider. It signs every callback with
  HMAC-SHA256 over the raw body using `PAYMENTS_SIMULATOR_SECRET`, supports
  success/failure/wrong-amount/duplicate/out-of-order scenarios, and is **hard-disabled when
  `NODE_ENV=production`**. In production with no live provider configured, initiating a
  payment fails closed with `payments_unavailable` — it never silently pretends to succeed.

### 7.2 Verification rules (server-side only)

A payment becomes `verified` only when, inside one transaction:

1. the callback signature is valid (HMAC) or the source is the documented allowlist;
2. the `provider_ref` matches an attempt we created;
3. `evidence.amount === attempt.expected_amount` (whole KES);
4. `evidence.provider_ref` has not already been used by another verified payment;
5. the attempt is not already terminal for another reason.

Any failure → `needs_review` (never `verified`), with the evidence stored. The browser is
never consulted.

### 7.3 Reconciliation

- `payment_attempts.expires_at` + a sweep marks abandoned attempts `expired`.
- A reconciliation task queries the provider for `pending` attempts older than N minutes and
  records the result — the only path that can verify a payment whose callback was lost.
- Ops dashboard shows: pending attempts, `needs_review` payments, verified-but-no-order
  anomalies (should be impossible; the check exists to prove it).

### 7.4 Settlement and payout gate

`settings.release_gate` ∈ `{ delivered, completed }` (default `delivered`); release requires
payment `verified`, order in a releasing stage, no hold, no open dispute. Release creates
payout rows from `order_terms` — never from recomputation — and is audited, idempotent and
manual. **The product says "payment protection", not escrow**, and the runbook states what
must be legally verified before describing held funds as escrow.

---

## 8. Background work

One durable model, no queue service:

- `outbox` rows are written in the same transaction as the business change.
- A worker loop claims batches with `processed_at IS NULL AND next_attempt_at <= now`,
  dispatches by `kind` (email, notification fan-out, provider reconciliation), marks done
  or schedules retry with exponential backoff and a max attempt count.
- Expiry sweeps (quotes, offers, attempts) and reconciliation run on a timer, each a
  SQL-driven idempotent statement.
- The worker runs in-process by default (`WORKER=inline`) for development and as a separate
  `WORKER=process` entry point in production. Because state is in the DB, a crash loses
  nothing.

Known limitation, documented: SQLite gives one writer; the inline worker must run on the
same host. That is acceptable for the target volume and is the reason PostgreSQL is the
first production migration.

---

## 9. Deployment

**Local/demo (what this repository supports today, fully tested):**

```
yarn install
yarn db:migrate
yarn seed                     # demo accounts, printer rate card, fee policy
yarn dev                      # api :4000, web :5173 (vite proxy /api → :4000)
```

**Production shape (configuration provided, not executed):**

- One app host (systemd units: `printy-api`, `printy-worker`) behind Caddy/nginx with TLS.
- PostgreSQL 16 instead of SQLite (migration path below); media on a private object store or
  an encrypted volume; nightly `pg_dump` + media snapshot, restore drill monthly.
- Environment through systemd `EnvironmentFile` (never committed); `NODE_ENV=production`,
  `PAYMENTS_MODE` explicit, `TRUSTED_PROXIES` set, `SESSION_COOKIE_SECURE=true`.
- Health endpoints `/api/health` (liveness) and `/api/ready` (DB + migrations + storage).

**PostgreSQL migration path:** the schema is plain SQL with portable types; steps are
(1) replace `better-sqlite3` with `pg` behind the existing repository interfaces,
(2) swap `AUTOINCREMENT` for identity/ULID (already ULIDs), (3) add `SERIALIZABLE` isolation
for the accept/verify paths or keep the same revision + unique-constraint controls,
(4) re-run the entire test suite against PostgreSQL in CI. Recorded as gate G2 because it is
**not** verified here.

---

## 10. Architecture decisions log

| ADR | Decision | Consequence |
| --- | --- | --- |
| ADR-01 | One datastore, modular monolith | Simplest correct system; no distributed transactions |
| ADR-02 | Money as integer cents, whole KES at the payment boundary | Exact; DB CHECK enforces the invariant |
| ADR-03 | Server sessions, not JWT | Revocable, no token in JS, no rotation race |
| ADR-04 | Audience-shaped endpoints + one projection table | Privacy is enforced once, tested exhaustively |
| ADR-05 | Explicit state tables + `allowed_actions` in responses | UI cannot invent workflow |
| ADR-06 | Durable outbox instead of a queue | Crash-safe async without new infrastructure |
| ADR-07 | Simulator provider, fail-closed production | Honest demo; no fake real payments |
| ADR-08 | SQLite now, PostgreSQL as the first production gate | What is tested is what runs; the gap is named |
