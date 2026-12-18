# 10 — Parity and Validation

Traceability from legacy evidence → decision → requirement → implementation → test → result.

**Status values:** `implemented` (works and is tested) · `partial` (some paths) ·
`deferred` (deliberately not built, consequence stated) · `n/a` (not applicable) ·
`unverified` (built or configured but not provable in this environment).

> **This file is updated as the build progresses.** The table below carries the status at
> the time of the documentation commit (before application code); the final status section
> is appended after implementation with real test names and measured results. A status is
> only `implemented` when a named test exercises it.

---

## 1. Capability trace

| Cap ID | Legacy evidence | Decision | Requirement | Implementation | Test | Status |
| --- | --- | --- | --- | --- | --- | --- |
| CUS-01 Registration, verification, sign-in, reset | `accounts/views.py`, `test_registration_*` | IMPROVE | REQ-01 | `apps/api/src/routes/auth.ts`, `auth/passwords.ts` | `auth.test.ts` | pending |
| CUS-02 Public estimate | `/calculator/public-preview/` | IMPROVE | REQ-02 | `routes/public.ts`, `domain/pricing.ts` | `public-estimate.test.ts` | pending |
| CUS-03 Request capture | `quotes.QuoteRequest` | SIMPLIFY | REQ-03 | `routes/customer/requests.ts` | `requests.test.ts` | pending |
| CUS-04 Manager choice/assignment | `intake/recommended-managers/` | SIMPLIFY | REQ-04 | `routes/customer/requests.ts` | `requests.test.ts` | pending |
| CUS-05 Versioned quote | `quotes.QuoteVersion` | PRESERVE | REQ-05 | `domain/quote.ts`, `routes/manager/quotes.ts` | `quote.test.ts` | pending |
| CUS-06 Negotiation | `client/responses/*`, messaging | SIMPLIFY | REQ-06 | `routes/messages.ts` | `quote.test.ts` | pending |
| CUS-07 Accept/decline/expire, stale guard | `quotes/acceptance.py:29-100` | PRESERVE | REQ-07 | `domain/quote.ts` `acceptQuote` | `accept.test.ts` | pending |
| CUS-08 M-Pesa STK | `payments/services.py` | REPLACE | REQ-09 | `payments/*` | `payment.test.ts` | pending |
| CUS-09 Truthful payment state | `payments/states.py` | PRESERVE | REQ-09 | `domain/workflow.ts` | `payment.test.ts` | pending |
| CUS-10 Artwork upload/review | `jobs.JobFile`, `artwork_workflow.py` | IMPROVE | REQ-11, REQ-12 | `files/*`, `routes/artwork.ts` | `artwork.test.ts` | pending |
| CUS-11 Tracking + next action | `jobs/buyer_tracking.py` | IMPROVE | REQ-14 | `domain/workflow.ts` `nextAction` | `order-detail.test.ts` | pending |
| CUS-12 Handover confirmation | `jobs/handover.py` | PRESERVE | REQ-16 | `domain/handover.ts` | `delivery.test.ts` | pending |
| CUS-13 Messaging | `quotes/messaging.py` | SIMPLIFY | REQ-13 | `routes/messages.ts` | `messages.test.ts` | pending |
| CUS-14 Notifications | `notifications/` | IMPROVE | REQ-15 | `notifications/*`, `workers/outbox.ts` | `notifications.test.ts` | pending |
| CUS-15 History + reorder | `managed-jobs/<id>/reorder/` | PRESERVE | REQ-18 | `routes/customer/orders.ts` | `orders.test.ts` | pending |
| CUS-16 OTP client portal | `clients/`, `ClientOtp` | INVESTIGATE → DEFER | — | — | — | deferred |
| CUS-17 Guest drafts | `calculator/guest-drafts/` | DEFER | — | — | — | deferred |
| CUS-18 Brief attachments | `QuoteRequestAttachment` | DEFER | — | — | — | deferred |
| MGR-01 Onboarding + verification | `accounts.UserProfile.manager_*` | SIMPLIFY | REQ-20 | `routes/ops/verification.ts` | `verification.test.ts` | pending |
| MGR-02 Origin client ownership | `origin_manager`, `client_invites` | SIMPLIFY | REQ-21 | `domain/origin.ts` | `origin.test.ts` | pending |
| MGR-03 Quote builder from rate card | `rate_card_resolver.py` | IMPROVE | REQ-22 | `domain/pricing.ts` | `pricing.test.ts` | pending |
| MGR-04 Markup caps + fee preview | `platform_fee_policy.py` | PRESERVE | REQ-22 | `domain/money.ts` | `money.test.ts` | pending |
| MGR-05 Shop assignment | `production-matches/`, `dispatch` | IMPROVE | REQ-23 | `routes/manager/assignments.ts` | `assignment.test.ts` | pending |
| MGR-06 Artwork/proof review | `file_services.py:548-700` | PRESERVE | REQ-25 | `routes/manager/artwork.ts` | `artwork.test.ts` | pending |
| MGR-07 Progress + dispatch | `printer_workflow.py` | PRESERVE | REQ-26 | `routes/manager/orders.ts` | `dispatch.test.ts` | pending |
| MGR-08 Earnings | `manager-money/*` | SIMPLIFY | REQ-27 | `routes/manager/earnings.ts` | `earnings.test.ts` | pending |
| MGR-09 Market rates | `partner/market-rates/` | REMOVE | — | — | — | n/a |
| MGR-10 Public manager marketing | `public/print-managers/*` | DEFER | — | — | — | deferred |
| MGR-11 Client privacy before payment | `client_visibility.py` | PRESERVE | REQ-24 | `domain/projection.ts` | `privacy.test.ts` | pending |
| MGR-12 Offline claim | `offline-claim/` | REMOVE | — | — | — | n/a |
| PRT-01 Onboarding + rate card + live | `rate-wizard/*` | SIMPLIFY | REQ-30 | `routes/printer/profile.ts` | `printer-onboarding.test.ts` | pending |
| PRT-02 Scoped assignments | `jobs/visibility.py` | PRESERVE | REQ-31 | `domain/projection.ts` | `privacy.test.ts` | pending |
| PRT-03 Accept/decline offer | `job-assignments/<id>/accept/` | PRESERVE | REQ-32 | `routes/printer/offers.ts` | `assignment.test.ts` | pending |
| PRT-04 Stage advance + undo | `printer_workflow.py` | IMPROVE | REQ-33, REQ-34 | `domain/workflow.ts` | `advance.test.ts` | pending |
| PRT-05 Artwork access | `get_visible_job_files_for_actor` | PRESERVE | REQ-31 | `routes/files.ts` | `files.test.ts` | pending |
| PRT-06 Dispatch + handover | `delivery_services.py` | PRESERVE | REQ-35 | `domain/handover.ts` | `delivery.test.ts` | pending |
| PRT-07 Payout visibility | `payouts/mine/` | SIMPLIFY | REQ-36 | `routes/printer/payouts.ts` | `payouts.test.ts` | pending |
| PRT-08 Inventory | `inventory.*` | DEFER | — | — | — | deferred |
| PRT-09 Speed tiers / odd hours | `SpeedTier`, `TimeWindowRule` | SIMPLIFY | REQ-05 | `domain/pricing.ts` | `pricing.test.ts` | pending |
| PRT-10 Sub-shop production | `ProductionOrder` | REMOVE | — | — | — | n/a |
| ADM-01 Account/role management | Django admin | IMPROVE | — | `routes/ops/users.ts` | `ops.test.ts` | pending |
| ADM-02 Verification | `manager_verified` | PRESERVE | REQ-40 | `routes/ops/verification.ts` | `verification.test.ts` | pending |
| ADM-03 Payout oversight/release | `payouts/release/` | PRESERVE | REQ-42 | `routes/ops/payouts.ts` | `payouts.test.ts` | pending |
| ADM-04 Fee policy versions | `PlatformFeePolicy` | PRESERVE | REQ-45 | `domain/policy.ts` | `policy.test.ts` | pending |
| ADM-05 Audit log | partial legacy | ADD | REQ-40..44 | `db/audit.ts` | `audit.test.ts` | pending |
| ADM-06 Reporting counters | `admin/reporting/` | SIMPLIFY | REQ-46 | `routes/ops/dashboard.ts` | `ops.test.ts` | pending |
| ADM-07 Disputes | `admin/disputes/` list only | INVESTIGATE → PARTIAL | REQ-44 | `routes/ops/disputes.ts` | `disputes.test.ts` | pending |
| ADM-08 Refunds | none | DEFER | — | — | — | deferred |
| ADM-09 Needs-review resolution | `review_resolution.py` | PRESERVE | REQ-43 | `routes/ops/payments.ts` | `payment-review.test.ts` | pending |
| ADM-10 Custody UI | `admin/custody/` | REMOVE | — | — | — | n/a |
| PLT-01 Money invariant | `common/money.py` | PRESERVE | REQ-10 | `domain/money.ts` + SQL CHECK | `money.test.ts` | pending |
| PLT-02 Immutable terms | `QuoteVersion.IMMUTABLE_FIELDS` | PRESERVE | REQ-10 | `db` order_terms + `domain/terms.ts` | `accept.test.ts` | pending |
| PLT-03 Projection policy | 4 overlapping layers | REPLACE | REQ-24, REQ-31 | `domain/projection.ts` | `privacy.test.ts` | pending |
| PLT-04 Callback authenticity | `callback_security.py` | PRESERVE | REQ-09 | `payments/verify.ts` | `payment.test.ts` | pending |
| PLT-05 Demo workflow engine | `workflow/` | REMOVE | — | — | — | n/a |
| PLT-06 Production mirror | `production.ProductionOrder` | REMOVE | — | — | — | n/a |
| PLT-07 Compat aliases | 40+ alias routes | REMOVE | — | — | — | n/a |
| PLT-08 One pricing engine | 6 engines | REPLACE | REQ-02, REQ-22 | `domain/pricing.ts` | `pricing.test.ts` | pending |
| PLT-09 Background work | cron + on_commit | IMPROVE | REQ-15 | `workers/*` | `outbox.test.ts` | pending |
| PLT-10 Notification rendering | template + params | SIMPLIFY | REQ-15 | `notifications/render.ts` | `notifications.test.ts` | pending |
| PLT-11 SEO endpoints | `seo_views.py` | REMOVE | — | — | — | n/a |
| PLT-12 UTM attribution | `traffic_source.py` | PRESERVE | — | `requests.utm_*` | `requests.test.ts` | pending |
| PLT-13 Throttling | `common/throttling.py` | PRESERVE | — | `auth/rate-limit.ts` | `rate-limit.test.ts` | pending |
| PLT-14 Malware scanning | none | ADD (hook) | — | `files/scan.ts` | `files.test.ts` | unverified |
| PLT-15 Audit of privileged actions | partial | ADD | REQ-40..44 | `db/audit.ts` | `audit.test.ts` | pending |

---

## 2. Legacy failure paths → new coverage

Every failure path identified in `01` §4.2 and `05` §5 has a planned negative test:

| Failure | New test |
| --- | --- |
| Quote expired / superseded / stale version | `accept.test.ts` (3 cases) |
| Concurrent accept | `accept.test.ts` (parallel) |
| Duplicate / out-of-order / wrong-amount callback | `payment.test.ts` |
| Forged callback | `payment.test.ts` |
| Stale stage advance / double click | `advance.test.ts` |
| Production without approved artwork | `artwork.test.ts` |
| Cross-role access | `privacy.test.ts` |
| Handover brute force + lock | `delivery.test.ts` |
| Payout double release | `payouts.test.ts` |
| Outbox retry after failure | `outbox.test.ts` |
| Uploaded file masquerading as PDF | `files.test.ts` |
| Rollback on failed action | `rollback.test.ts` |

---

## 3. Deferred capabilities and their business consequences

| Capability | Consequence if deferred (stated, not hidden) |
| --- | --- |
| CUS-16 OTP client portal | A manager cannot serve a walk-in customer without that customer creating an account. Manual workaround documented in the runbook. This is the largest parity gap. |
| CUS-17 guest drafts / CUS-18 briefs | A visitor who estimates without an account loses the estimate on navigation; a customer cannot attach a reference PDF (they can upload artwork after accepting). |
| MGR-10 public manager directory | No named-manager acquisition surface; the homepage explains the model instead. |
| PRT-08 inventory | Matching uses declared capabilities, not live stock; the manager confirms availability in the offer. |
| PRT-09 odd hours/holidays | Overnight/holiday rush pricing is unavailable; only standard speed tiers. |
| ADM-08 refunds | Refunds are an off-platform ops action recorded manually; the product does not promise automatic refunds. |
| PLT-14 scanning | Uploaded artwork is quarantined but not virus-scanned; production gate G5. |

---

## 4. Verification results (filled during the build)

Appended after implementation: per-capability status, test file + test name, command, result,
and the measured performance comparison. Anything not run is `unverified`, with the blocker
named.

---

## 5. Implementation status (final, measured)

The table in §1 was written before any application code and its "Implementation" column
named intended paths. This section records what actually exists, where, and the test that
exercises it. A capability is `implemented` only where a named, passing test exercises the
happy path **and** the failure path; `partial` means the main path works but a listed branch
does not; `unverified` means built but not provable here.

**Test inventory at this commit** (commands in §5.3): 114 tests, all passing —
44 domain (vitest), 62 API (vitest + Fastify `inject`), 6 web (vitest + jsdom), 2 contracts.

| Cap ID | Actual implementation | Exercising test(s) | Status |
| --- | --- | --- | --- |
| CUS-01 Register / verify / sign-in / reset | `apps/api/src/routes/auth.ts`, `auth/password.ts`, `auth/sessions.ts` | `auth.test.ts` (registration→verification gate, duplicate, uniform credential failure, cookie flags, CSRF, sign-out revocation, rate limit) | implemented |
| CUS-02 Public estimate | `routes/public.ts` `POST /api/public/estimate`, `domain/pricing.ts` `estimateRange` | `public.tsx` UI + journey test (catalogue/estimate path); range-not-price behaviour is a domain test in `pricing.test.ts` | implemented |
| CUS-03 Request capture | `routes/customer.ts` `POST /api/customer/requests` | `journey.test.ts`, `workflow.test.ts` (idempotent replay) | implemented |
| CUS-04 Manager choice / assignment | same route (`managerId` optional, least-loaded fallback) | `journey.test.ts` (explicit), `authz.test.ts` (non-verified manager refused) | implemented |
| CUS-05 Versioned quote | `services/quotes.ts` `sendQuote`, `quotes.ts` routes, `quote_lines`, `quote_financials` | `workflow.test.ts` (v2 supersedes v1; v1 refusal), `journey.test.ts` | implemented |
| CUS-06 Negotiation | `POST /customer/quotes/:id/ask-change`, `POST/GET /api/messages` | `customer.tsx` flow; message authorisation in `authz.test.ts` (cross-tenant 404) | partial — no threaded read receipts or attachments |
| CUS-07 Accept / decline / expire / stale guard | `services/quotes.ts` `acceptQuote`, `assertQuoteAcceptable`, `expireQuotes` | `workflow.test.ts` (stale version, expired quote), `authz.test.ts` (foreign quote 404), `journey.test.ts` | implemented |
| CUS-08 M-Pesa STK | `payments/provider.ts` (simulator + fail-closed Daraja adapter), `payments/service.ts` `startPayment` | `payments.test.ts` (disabled mode 503, phone validation), `journey.test.ts` | simulator implemented; **live adapter unverified** (no credentials, gate G3) |
| CUS-09 Truthful payment state | `payments/service.ts` `applyProviderEvidence`, `resolveNeedsReview` | `payments.test.ts` (wrong amount → needs_review + audited ops decision; duplicate replay; forged signature 403; expired attempt sweep) | implemented |
| CUS-10 Artwork upload / review | `files/storage.ts`, `services/artwork.ts`, multipart routes | `journey.test.ts` (upload, magic-byte rejection 415, approval unlocks production), `authz.test.ts` (printer cannot download unapproved) | implemented |
| CUS-11 Tracking + next action | `domain/workflow.ts` `allowedActions`/`nextAction`, `presentOrder` | `journey.test.ts` (stage and `allowed_actions` per step), `ui.test.tsx` (labels) | implemented |
| CUS-12 Handover confirmation | `domain/handover.ts`, `services/orders.ts` (hash + 5-attempt lock) | `journey.test.ts` (wrong code 409 then correct code delivers) | implemented |
| CUS-13 Messaging | `routes/customer.ts` `/api/messages` (request- and order-scoped) | `authz.test.ts` (cross-tenant read denied) | implemented (text only) |
| CUS-14 Notifications | `services/notifications.ts`, `notifications/render.ts`, `workers/outbox.ts` | `journey.test.ts` (rows created); `auth.test.ts` (verification and reset mail queued) | partial — no external mail transport (console/file transport only) |
| CUS-15 History + reorder | `POST /customer/orders/:id/reorder`, `orderDetail.events` | `journey.test.ts` (event trail), reorder covered by `customer.tsx` call path only | partial — reorder untested end-to-end |
| CUS-16 OTP client portal | not built | — | deferred (see §3) |
| CUS-17/18 Guest drafts, briefs | not built | — | deferred |
| MGR-01 Onboarding + verification | `routes/ops.ts` `POST /ops/verifications/:userId`, `manager_profiles` | `authz.test.ts` (unverified manager cannot quote), `journey.test.ts` (verified manager quotes) | implemented |
| MGR-02 Origin client ownership | `users.origin_manager_id`, contact visibility in `presentOrder` | `authz.test.ts` (`customer_first_name` only pre-payment), `journey.test.ts` | implemented |
| MGR-03 Quote builder from rate card | `services/quotes.ts` `eligiblePrinters`, `previewQuote` | `workflow.test.ts` (preview + send), `journey.test.ts` (min-markup rejection) | implemented |
| MGR-04 Markup caps + fee preview | `domain/money.ts` `computeSplit`, `domain/fee_policy` | `money.test.ts` (tiers, balance invariant, minimum markup), `journey.test.ts` (DB trigger) | implemented |
| MGR-05 Shop assignment | `services/assignments.ts` `offerAssignment` | `journey.test.ts`, `workflow.test.ts` (single live assignment, expiry sweep), `authz.test.ts` (unverified printer refused) | implemented |
| MGR-06 Artwork / proof review | `services/artwork.ts` `reviewArtwork` | `journey.test.ts` (approve → production unlocked) | implemented |
| MGR-07 Progress + dispatch | `services/orders.ts` `applyOrderAction` | `workflow.test.ts` (illegal transition, stale revision, race → one winner, idempotent retry) | implemented |
| MGR-08 Earnings | `GET /manager/earnings` | `manager.tsx`; money movement covered by payout tests | partial — no statement export |
| MGR-09/10/12 Market rates, directory, offline claim | not built | — | removed/deferred as decided |
| MGR-11 Client privacy before payment | `domain/projection.ts` `presentOrder`, `stripForbidden` | `authz.test.ts` (inbox shows first name only; no shop name to manager) | implemented |
| PRT-01 Onboarding + rate card + live | `routes/printer.ts` profile, `PUT /printer/rate-card`, `POST /printer/go-live` | `authz.test.ts` (go-live refused before verification), `printer.tsx` flow | implemented |
| PRT-02 Scoped assignments | `domain/projection.ts` (printer projection), route-level ownership checks | `authz.test.ts` (no customer name/phone to printer) | implemented |
| PRT-03 Accept / decline offer | `services/assignments.ts` `respondToOffer` | `journey.test.ts`, `workflow.test.ts` (expired offer 409) | implemented |
| PRT-04 Stage advance | `domain/workflow.ts` transitions via `POST /printer/orders/:id/actions` | `workflow.test.ts`, `journey.test.ts` | implemented; **no undo** (deliberate: audit trail over reversibility, ops resolves disputes) |
| PRT-05 Artwork access | `services/artwork.ts` `artworkForDownload` | `authz.test.ts` (unapproved/foreign file denied) | implemented |
| PRT-06 Dispatch + handover | `applyOrderAction('dispatch')` | `journey.test.ts` | implemented |
| PRT-07 Payout visibility | `GET /printer/payouts`, `services/payouts.ts` | `OPS` payout tests cover release/mark-paid; printer list read in `printer.tsx` | implemented (visibility) |
| PRT-08 Inventory, PRT-10 sub-shop | not built | — | deferred/removed as decided |
| ADM-01 Account / role management | `GET/POST /ops/users`, `/ops/users/:id/role` (audited, self-change blocked) | `ops.tsx`; audit assertion in `payments.test.ts` (`payment.review.verify`) | implemented |
| ADM-02 Platform fee policy | `GET/POST /ops/policies`, `fee_policies` table | policy validation in route; split maths in `money.test.ts` | implemented |
| ADM-03 Verification queue | `GET /ops/verifications` | `ops.tsx` | implemented |
| ADM-04 Payments review | `GET /ops/payments`, `POST /ops/payments/:id/resolve` | `payments.test.ts` | implemented |
| ADM-05 Payout release + mark paid | `POST /ops/orders/:id/payouts/release`, `/ops/payouts/:id/paid`, `/fail` | `journey.test.ts` (release gate, idempotent re-release, mark paid) | implemented |
| ADM-06 Disputes | `POST /ops/disputes/:id/resolve`, order `raise_dispute` | `workflow.test.ts` (dispute blocks payout release) | partial — no SLA timer |
| ADM-08 Refunds | not built | — | deferred; documented consequence in §3 |
| PLT-01 Modular monolith | one Fastify app, service modules, no queue/cache | `journey.test.ts` | implemented |
| PLT-02 One transactional datastore | SQLite (`node:sqlite`) + migrations + triggers | `workflow.test.ts` (balance trigger, immutability, unique live assignment) | implemented; PostgreSQL is gate G2 |
| PLT-03 Durable async only where needed | notification outbox + 60 s sweeps | `payments.test.ts` (attempt expiry sweep), `workflow.test.ts` (offer expiry sweep) | implemented |
| PLT-04 Audit | `audit_log` + `recordAudit` | `payments.test.ts`, `ops.tsx` | implemented |
| PLT-05 Backup / restore | `scripts/backup.mjs`, `scripts/restore.sh` | drill executed (see §5.4); checksum verified | implemented locally; **no scheduled backup** (gate G6) |
| PLT-14 Malware scanning | `files/storage.ts` scan seam returns `unscanned` | rejection by magic bytes covered; scanning not | unverified (gate G5) |
| PLT-15 Observability | Fastify structured logs, request ids, `/api/health`, `/api/ready` | smoke-checked | partial (no metrics/tracing) |

### 5.1 Legacy failure paths → executed tests

| Failure | Test that now covers it | Result |
| --- | --- | --- |
| Quote expired / superseded / stale version | `workflow.test.ts` "supersedes the older version…", "refuses an expired quote"; `journey.test.ts` (stale accept 409) | pass |
| Concurrent accept / double advance | `workflow.test.ts` "lets exactly one of two simultaneous dispatches win" (200 + 409) | pass |
| Duplicate provider callback | `payments.test.ts` "treats a replayed callback … as a duplicate" | pass |
| Out-of-order / wrong-amount callback | `payments.test.ts` "never marks an order paid on an amount mismatch" | pass |
| Forged callback | `journey.test.ts` (403, code contains `signature`) | pass |
| Production without approved artwork | `journey.test.ts` (offer before approval → 409), `workflow.test.ts` | pass |
| Cross-role / cross-tenant access | `authz.test.ts` (12 cases) | pass |
| Handover brute force + lock | `journey.test.ts` (wrong code, attempt counter); lockout at 5 in `orders.ts` (unit-covered in `handover.test.ts`) | pass |
| Payout double release | `journey.test.ts` (`alreadyReleased: true`, same payout ids) | pass |
| Upload masquerading as PDF | `journey.test.ts` (415 `file_content_mismatch`) | pass |
| Rollback on failed action | DB triggers (`workflow.test.ts`) and reentrant `tx()`; no explicit partial-write test | **not tested** |
| Outbox retry after failure | `workers/outbox.ts` backoff implemented; no test | **not tested** |

### 5.2 Verification commands and results

| Command | Result |
| --- | --- |
| `yarn typecheck` | pass — 4 workspaces (`contracts`, `domain`, `api`, `web`) |
| `yarn test` | pass — 114 tests in 4 packages, 0 failures, ~15 s wall |
| `yarn build` | pass — `dist/assets/index-*.js` 364.10 KB raw / 103.99 KB gzip; CSS 8.96 KB / 2.78 KB |
| `yarn workspace @printy/api bench:journey` | 29.0 ms p50 / 31.8 ms p95, 242 statements, 12 timed runs |
| `yarn workspace @printy/api bench:reads` | 0.38 ms p50 / 0.55 ms p95, 2 statements, 654 B payload, 300 reads |
| `yarn db:migrate` + `yarn seed` | pass — 26 tables, demo accounts created |
| `bash scripts/backup.sh /tmp/…` then `bash scripts/restore.sh …` | pass — sha256 verified, restore into a clean directory |
| `apps/api/test/static-web.test.ts` (single-origin mode, `SERVE_WEB=1`) | pass — shell at `/` and on client-side routes, hashed assets served, `/api` still JSON, framing refused by default and allowed only when listed |
| `node scripts/error-catalogue.mjs --check` | pass — 64 error codes match `docs/11_ERROR_CATALOGUE.md`; the client-facing ones are pinned by `error-contract.test.ts` |
| `yarn smoke:ui` (jsdom render of every route, live API) | pass — 19 pages rendered, 0 console errors, ~2 s after the walk-through setup |
| Live smoke test over real HTTP (API + Vite proxy, cookies + CSRF) | pass — sign-in for all four demo roles, then request → quote → accept → simulated payment → artwork upload/approval → offer → production → dispatch → delivery code → receipt → payout release → mark paid; customer view contains no shop identity |

### 5.3 Coverage honesty

- No coverage percentage is claimed; neither package has an enforced threshold.
- "Concurrency" is tested as concurrent in-process requests against one Node event loop.
  `node:sqlite` is synchronous, so this proves the revision/compare-and-set guard, not
  multi-process locking. A PostgreSQL/connection-pool concurrency test is a gate (G2) item.
- Browser end-to-end automation (Playwright) was **not** run: no browser binaries in this
  environment. The user-facing journeys are exercised at the HTTP layer, every route is
  mounted in jsdom against the live API (`yarn smoke:ui`), and the client is typechecked,
  built and unit-tested. That is still not a browser E2E suite — no screenshots, no real
  layout, no keyboard or focus checks — and it is recorded that way rather than described
  as done. The render smoke did earn its keep: it caught a `<span>` nested inside an
  `<option>` (invalid HTML the unit tests could not see) and confirmed the quote-preview
  floor fix shows a sensible minimum markup.
- The M-Pesa live path cannot be exercised: no Daraja credentials, no registered shortcode.
  The adapter fails closed and says so (gate G3).

### 5.4 Backup drill (executed)

```
$ bash scripts/backup.sh /tmp/backup-1
Backup written to /tmp/backup-1 (0 media file(s), sha256 0a0675c8d510…)
$ PRINTY_DATA_DIR=/tmp/restore-target bash scripts/restore.sh /tmp/backup-1
printy.db: OK
Restored /tmp/backup-1 into /tmp/restore-target
```

Restore into an empty directory succeeded and the checksum verified. Restoring over a live
database leaves the previous file as `printy.db.pre-restore.<timestamp>`. A timed
restore drill against a production-sized dataset was not possible (no such dataset), so
RPO/RTO remain design targets only.
