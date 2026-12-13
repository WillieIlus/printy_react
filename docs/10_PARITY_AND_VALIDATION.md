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
