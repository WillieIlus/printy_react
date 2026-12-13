# 01 — Repository Audit

**Status:** complete for the scope below.
**Audit date:** 2026-12-13.
**Auditor:** Principal engineering review for the `printy_react` rebuild.

This document records what the two read-only source repositories actually contain. Every
finding is labelled:

- **Observed** — read directly in source; path and symbol given.
- **Test-backed** — asserted by an existing test in either repository.
- **Inference** — my reading of intent, not proven by code.
- **Unresolved** — cannot be settled from the repository alone.

The READMEs and the `docs/` trees of both repositories were treated as *leads*. Several
claims in them are contradicted by code; those contradictions are recorded in §7.

---

## 1. Sources and scope

| Repository | Revision reviewed | Commit date | Local copy |
| --- | --- | --- | --- |
| `WillieIlus/printy_api` | `4096835b92bb7633f475b85687b1229d5ccc7af6` (`main`) | 2026-12-13 21:08 +0300 | `/home/user/sources/printy_api` (read-only) |
| `WillieIlus/printy_ui` | `73e6759c9bb6e22db756d24fcc75396b86415d19` (`main`) | 2026-12-13 22:46 +0300 | `/home/user/sources/printy_ui` (read-only) |

Neither source was modified, forked, or pushed to. The destination
(`WillieIlus/printy_react`) had exactly one commit (`85e12dc Initial commit`) containing a
15-byte `README.md`; nothing pre-existing needed preserving beyond that file.

### Size and shape

| Metric | printy_api | printy_ui |
| --- | --- | --- |
| Files (excluding `.git`, `node_modules`) | 682 Python files | 1,552 files |
| Lines of Python | ≈157,000 | — |
| Django apps / Nuxt layers | 27 top-level apps | 17 Pinia stores, 42 active components |
| Migrations | 75 migration modules | n/a |
| HTTP routes | 280 `path()`/`re_path()` entries, 277 named | 32 active page files; 63 archived page files |
| Tests | 173 `test_*.py` files, 2,020 `def test_` functions | 46 vitest files, 0 committed Playwright specs (`e2e/` present, empty of specs) |

### What I actually read

Full reads: `README.md`, `docs/CANONICAL_MODELS.md`, `docs/QUOTE_ACCESS_RULES.md`,
`config/settings.py` (selected ranges), all of `api/urls.py`, `common/money.py`,
`payments/states.py`, `pricing/services/platform_fee_policy.py`, `jobs/choices.py`,
`jobs/workflow.py`, `jobs/handover.py`, `jobs/visibility.py`, `jobs/payout_services.py`
(head), `jobs/file_services.py` (selected), `accounts/services/roles.py`,
`accounts/services/client_visibility.py`, `quotes/models.py` (key model blocks),
`quotes/acceptance.py` (head), `api/visibility.py` (head), `api/permissions.py`
(structure), plus the Nuxt config, `package.json`, page tree, `stores/auth.ts`,
`shared/api.ts`, and four active pages.

Sampled, not read in full: the remaining 270-odd backend modules and 230 frontend files.
Where a statement below depends on a module I only sampled, it is labelled **Inference**.

Not reviewed: `figma-export/`, `qa-artifacts/`, `qa/` (UI), `templates/` (API), locale
message catalogues, and the archived Vue tree beyond counting it. The archived tree is
excluded from the Nuxt build (`nuxt.config.ts` → `ignore: ['_archive/**', 'new-design/**']`,
**Observed**), so it is not part of the live product.

---

## 2. Backend: what exists

### 2.1 Application layout (Observed)

`accounts`, `shops`, `catalog`, `inventory`, `pricing`, `quotes`, `jobs`, `production`,
`payments`, `mpesa_payments`, `clients`, `client_calculator`, `notifications`, `contact`,
`locations` (empty), `setup`, `workflow`, `api`, `services`, `common`, `core`.

Two structural facts dominate the codebase:

1. **`api/` is a god module.** 90 files / ≈36,700 lines — the largest app, containing
   views, serializers, permissions, visibility, throttling, dashboards, admin ops, SEO and
   analytics. Business logic leaks between `api/`, `quotes/` and `jobs/` (for example
   `api/payment_views.py` decides payment initiation, while `payments/services.py` decides
   verification).
2. **Four competing "quote" concepts.** `quotes.QuoteRequest`, `quotes.Quote`,
   `quotes.ProductionOption`, `quotes.QuoteVersion`, plus `client_calculator` drafts and
   `CalculatorDraft`. The manager does not quote "their" price; the manager builds a shop
   quote and marks it up (`quotes/models.py:362` `Quote.shop` is a required FK to
   `shops.Shop`, while `QuoteRequest.assigned_manager` owns the relationship).

### 2.2 Domain model (Observed)

Canonical models are asserted by `docs/CANONICAL_MODELS.md` and match `models.py`:

- `accounts.User` (roles `client`, `partner`, `production`, `super_admin`; aliasing in
  `accounts/services/roles.py:58-76`), `accounts.UserProfile` (with `origin_manager`,
  manager public fields, areas), `accounts.ClientInvite`.
- `shops.Shop`; `catalog.Product*`; `inventory.Machine`, `inventory.Paper`;
  `pricing.PrintingRate`, `FinishingRate`, `ShopPricingSettings`, `VolumeDiscount`,
  `PlatformFeePolicy`, `SpeedTier`, `TimeWindowRule`, `PublicHoliday`, `WastePolicy`,
  `SetupCostPolicy`, `QuantityPricingTier`, `EstimatePolicy`, `ShopSpeedTierOptIn`,
  `ShopTimeWindowOptIn`, `ShopRateCardSetup`.
- `quotes.QuoteRequest`, `Quote`, `QuoteItem`, `ProductionOption`,
  `QuoteFinancialSplit`, `QuoteVersion`, `QuoteShareLink`, `CalculatorDraft`,
  `PriceTransaction`, `QuoteDateRevision`, `QuoteRequestMessage`.
- `jobs.ManagedJob`, `JobAssignment`, `ManagedJobPayout`, `JobFile`, `JobStatusEvent`,
  `JobEvent`, `OrderEvent`, `OrderEventReceipt`, `ViewerItemReadState`.
- `payments.Payment`, `payments.MpesaSTKRequest`, `payments.PaymentPhoneConsent`,
  `mpesa_payments.MpesaPayment` + transaction log + cached OAuth token.
- `production.ProductionOrder` (a mirror of the job, kept in sync by
  `jobs/assignment_services.py` and `jobs/delivery_services.py`).
- `workflow.*` (a second, independent state-machine universe — see §5).
- `notifications.Notification` (template key + params, rendered per recipient role at read
  time; `notifications/models.py:10-22`).

### 2.3 State vocabularies (Observed)

`jobs/choices.py`:

| Enum | Values | Comment |
| --- | --- | --- |
| `ManagedJobStatus` | draft, quoted, awaiting_payment, payment_confirmed, assigned, in_production, finishing, ready, delivered, completed, disputed, cancelled | 12 states |
| `ManagedJobPaymentStatus` | pending, confirmation_pending, confirmed, release_ready, payout_on_hold, released, refunded | mixes *verification* with *settlement* |
| `ManagedJobAssignmentStatus` | unassigned, assignment_pending, assigned, reassignment_required, overflow_review | |
| `ManagedJobExceptionStatus` | clear, production_issue, delivery_issue, dispute_open, ops_review | |
| `JobAssignmentStatus` | pending, accepted, rejected, in_production, finishing, ready, completed, cancelled, reassigned | |
| `JobFileStatus` | uploaded → manager_review → proof_uploaded → proof_approved (→ print_ready), plus rejected/replaced | |
| `Payments.Payment.status` | pending, processing, paid, failed, cancelled, expired, needs_review | the only authoritative one |

`quotes.Quote` and `QuoteRequest` carry a *third* vocabulary (`pending, modified, sent,
revised, accepted, rejected, declined, expired`) and the job carries a fourth
(`client_quote_status`, a free-text `CharField(max_length=32, blank=True)` at
`quotes/models.py:442` — **Observed**: unvalidated free text).

`payments/states.py` is a deliberate translation layer that maps the three money
vocabularies onto buyer-facing states (`not_started`, `awaiting_confirmation`, `paid`,
`failed`, `cancelled`, `timed_out`) and states that only a verified provider confirmation
may be shown as "Paid" (`payments/states.py:1-40`, **Observed**). This is the single best
idea in the legacy codebase and it is preserved in the rebuild.

### 2.4 Money (Observed, partly test-backed)

- `common/money.py` is a leaf module: `money()` = 2dp `ROUND_HALF_UP` for rates;
  `whole_kes()` = whole-shilling `ROUND_HALF_UP` "the single rounding point for every
  client-facing amount" (`common/money.py:67`); `require_whole_kes()` fails loudly at the
  Daraja boundary (`common/money.py:82`). Values coerce via `str()` to avoid binary-float
  drift.
- `pricing/services/platform_fee_policy.py` computes the split:
  `client_total = production_cost + manager_markup`;
  `shop_payout = production_cost × tier_shop_floor_multiple`;
  `manager_payout = min(markup, markup × tier_commission_cap)`;
  `printy_fee = client_total − shop_payout − manager_payout` as the **residual**
  (`_split_amounts`, `pricing/services/platform_fee_policy.py:190-204`).
- Tiers are keyed on production cost: `tier_a` < 1000, `tier_b` ≤ 10000, `tier_c` > 10000
  KES, each with a shop floor multiple, a manager commission cap and a max client-price
  multiple (`pricing/models.py:79`, defaults documented in
  `docs/CANONICAL_MODELS.md`).
- A minimum markup floor (`MarginFloorError`, `pricing/services/platform_fee_policy.py:26`)
  prevents a negative fee; a maximum client-price multiple blocks gouging. Both are
  *reject*, not *clamp*.
- Fee waiver when the quoting manager is the client's `origin_manager`
  (`pricing/services/fee_waiver.py`, referenced from `docs/CANONICAL_MODELS.md`).
- **Test-backed:** `tests/test_audit_documentation.py` recomputes the worked examples in
  `docs/CANONICAL_MODELS.md` (per that document's own statement); the tier arithmetic is
  also covered by `api/test_manager_money.py` and `pricing/` tests (sampled).

**Assessment.** The arithmetic is sound and unusually well documented. The *model* is
convoluted: the fee is not a rate, it is "whatever is left after a capped commission and a
floored shop payout", which means the platform's revenue per job is not predictable from
any single number, and `PlatformFeePolicy` carries many dead fields
(`printer_fee_rate`, `broker_margin_fee_rate`, `add_platform_fee_on_top` — documented as
deprecated and unread in `docs/CANONICAL_MODELS.md`). **Inference:** designers kept adding
knobs rather than replacing the formula.

### 2.5 Quoting, acceptance and versions (Observed, partly test-backed)

- `QuoteRequest` lifecycle: `draft → submitted → viewed → quoted → accepted | closed |
  cancelled` (`quotes/models.py:23-36`).
- Manager sourcing: `ProductionOption` holds a candidate shop + computed production cost
  (`quotes/models.py:579-627`); `services/production_matching.py` filters shops by machine
  size, GSM range, paper stock, rate-card readiness, finishing and computed cost.
- Quote build order (README and `pricing/services/`): imposition → itemized production
  lines → printer total → speed/time-window uplift → margin → Printy fee → buyer total.
- `QuoteVersion` is an append-only snapshot with an explicit `IMMUTABLE_FIELDS` tuple
  (`quotes/models.py:2162-2196`, **Observed**). Editing a sent quote must create a new
  version; `quotes/snapshots.py:mark_quote_outcome` records the terminal outcome.
- Acceptance (`quotes/acceptance.py:29` `accept_quote_for_payment`) validates actor,
  status, expiry, `price_updated` acknowledgement (`:68`), supersedes sibling quotes
  (`:104-106`), freezes the split and creates a `Payment`.
- Expiry default is **48 hours** (`quotes/guardrails.py:22`, overridable by
  `QUOTE_EXPIRY_HOURS`).

### 2.6 Payment and M-Pesa (Observed, partly test-backed)

- Two payment models: canonical `payments.Payment` (business intent) and
  `mpesa_payments.MpesaPayment` (provider transaction), with a callback audit log.
- `payments/services.py:237 mark_payment_paid()` is the single "paid" transition. It is
  idempotent (returns early when already paid), verifies `received == expected` unless an
  operator supplies `amount_override_reason`, writes `received_amount`, receipt, creates
  the `ManagedJob` and an `OrderEvent` (`payments/services.py:237-307`).
- `payments/callback_security.py` is a serious gate: shared-secret path segment compared
  with `hmac.compare_digest` (`:122`), source-IP allowlist (Safaricom ranges by default in
  production), trusted-proxy-only `X-Forwarded-For` walking, fail-closed when the secret is
  required but missing (`:1-25`). Refused callbacks get 403 and change nothing.
- Amount ambiguity is handled with `needs_review` rather than "paid"
  (`payments/services.py:787 _flag_stk_needs_review`), and reviewed by an audited
  super-admin path (`payments/review_resolution.py`).
- STK in-flight/expiry handling: `expire_stale_stk_requests` (`payments/services.py:365`).
- Payouts: `jobs/payout_services.py:19` allows release only when job status ∈ {ready,
  completed} **and** payment is confirmed; release is a human action. There is a B2C
  module (`payments/b2c.py`) for Daraja B2C, but the product does not appear to use it
  automatically. **Inference:** payouts are manual by design at this stage.

### 2.7 Roles, permissions and object access (Observed, test-backed in places)

- Role normalization is strict: aliases map onto four canonical roles and the active-role
  header (`X-Printy-Active-Role`) must be a role the account actually holds
  (`accounts/services/roles.py:25-42`).
- Permission classes are split per resource (`api/permissions.py:24-238`:
  `IsQuoteRequestBuyer`, `IsQuoteRequestSeller`, `IsQuoteOwner`, `IsShopOwner`,
  `PrintManagerMarketplaceAccess`, …) with staff bypasses.
- A separate projection layer strips forbidden keys by actor:
  `api/visibility.py:39 SHOP_IDENTITY_KEYS`, `:58 INTERNAL_FINANCIAL_KEYS`, `:89
  FORBIDDEN_CLIENT_PUBLIC_KEYS`, `:185 strip_forbidden_keys`. Actor-specific serializers
  exist for quotes, payments and managed jobs (`quotes/*_actor_serializers.py`,
  `payments/payment_actor_serializers.py`,
  `jobs/managed_job_actor_serializers.py`).
- Client-contact privacy before payment: `accounts/services/client_visibility.py` exposes
  only a first name until the job is paid, with an origin-manager exception. This is
  asserted by `api/test_manager_client_privacy_before_escrow.py` (test-backed).
- Job access scope for partners is a single `Q` object (`jobs/visibility.py:14`), shared
  by list and dispatch so they cannot drift.

**Assessment.** Authorization is *defensible but diffuse*: four overlapping mechanisms
(permission classes, per-actor serializers, a key-stripping projection, and ad-hoc
`_can_access_*` helpers such as `jobs/views.py:1297`). The risk is not a missing control
but **divergence**: a new endpoint only needs to forget one of the four to leak. That is
exactly what the repository's own audits kept finding (see §7).

### 2.8 Files and artwork (Observed)

- Extensions allowlist `{.jpg,.jpeg,.png,.pdf,.ai,.eps}` and a 50 MB cap
  (`jobs/file_services.py:31-32`).
- Visibility is per actor with excludes (proofs hidden from clients until released;
  delivery evidence hidden from partners) — `get_visible_job_files_for_actor`
  (`jobs/file_services.py:376`).
- Downloads go through `jobs/views.py:1297 JobFileDownloadView`: authenticated, job-scope
  check, then file-visibility check, then `FileResponse`.
- No malware scanning, no content-type sniffing, no private-object storage backend —
  `MEDIA_ROOT` is local disk (`config/settings.py:1160`). **Observed.**

### 2.9 Notifications, jobs, deployment (Observed)

- Notifications are structured (`template_key` + params) and rendered per recipient role
  at read time (`notifications/models.py:10-22`) — this solves the "one event, many
  audiences" privacy problem and is preserved conceptually in the rebuild.
- Background work is Django management commands (`expire_quotes`, payout retries,
  reconciliation reports) run by cron, plus `transaction.on_commit` hooks for dispatch.
  No queue/celery. `CACHES` is Redis in production, locmem locally
  (`config/settings.py:1063-1077`).
- Deployment: single Ubuntu host, gunicorn, nginx, `scripts/deploy.sh` with `flock`,
  fail-fast steps, health probe and rollback instructions; runbook in `docs/`.
- Settings refuse to boot on unsafe production configuration (`printy.E001`–`E016`), and
  `MPESA_FORCE_STUB` is hard-gated to `DEBUG=True` (`README.md`, **Observed in docs, not
  independently executed** — no Django runtime was available, see §8).

### 2.10 Test posture (Observed)

2,020 test functions across 173 files; much of it is phase-numbered regression memory
(`test_phase4_*`, `test_p11_*`, `test_b51b_*`). Names reveal the recurring failure classes:
printer leaks, manager visibility law, payment state vocabulary, callback amounts,
assignment races (`test_phase8_file_visibility.py`, `test_b51b_printer_leaks.py`,
`test_visibility_step5.py`, `test_manager_client_privacy_before_escrow.py`,
`test_routing_payment_counts_regressions.py`, …).

**Assessment.** The suite is evidence of real bugs, not of a design. Tests encode patch
history; several test modules import other test modules
(`api/test_b51b_printer_leaks.py:8` imports `api.test_actor_visibility` and comments about
double collection), which is a smell.

---

## 3. Frontend: what exists

### 3.1 Stack and shape (Observed)

Nuxt 4.4.6, Vue 3.5, Pinia 3, Tailwind 4 via Vite plugin, `ofetch`, `lucide-vue-next`.
Yarn 1.22. Two server routes plus a Nitro dev proxy so the browser never speaks CORS to
Django in development (`nuxt.config.ts:12-45`). Cookies hold access/refresh tokens
(`app/stores/auth.ts:53-54`, per the UI's own legal audit).

### 3.2 Active routes (Observed, `app/pages/`)

| Route | Purpose | Role |
| --- | --- | --- |
| `/` | marketing + public calculator + manager cards | public |
| `/sign-in`, `/sign-up`, `/auth/[page]` | auth | public |
| `/join/manager` | manager onboarding entry | public |
| `/q/[token]` | tokenised client quote page: accept/pay | client (signed out allowed) |
| `/client/[token]` | client portal link (OTP) | client |
| `/track`, `/track/[code]` | public job tracking | public |
| `/app/buyer`, `/app/buyer/new`, `/app/buyer/orders/[slug]` | buyer desk, new request, order detail | client |
| `/app/manager` (+ `quotes`, `quotes/[slug]`, `jobs`, `jobs/[slug]`, `clients`, `clients/[slug]`, `setup`) | manager desk | partner |
| `/app/printer` (+ `jobs/[slug]`, `rates`, `shop`, `setup`) | printer desk | production |
| `/app/settings`, `/notifications`, `/app/client-invite`, `/app/offline-claim` | account + edge flows | mixed |
| `/[legal]` | legal pages | public |

There is **no admin UI** in the active app. Administration is the Django admin
(**Observed**: no active admin page; the archived tree contains `_archive/pages/app/admin/*`
and `AdminShell` components, excluded from the build). The UI's own audit report states
staff work "in the Django admin, which is the real back-office UI"
(`report.md`, §"How Part B was run").

### 3.3 State and data access (Observed)

- 17 Pinia stores, including `auth`, `calculator`, `intake`, `manager`, `printer-jobs`,
  `client-jobs`, `tracked-jobs`, `messages`, `notifications`, `mpesa`, `responses`,
  `workflow`, `offline-claim`.
- `shared/api.ts` is a hand-rolled `ofetch` wrapper with single-flight refresh (because
  refresh tokens rotate), field-level error humanisation, upload progress over XHR, and an
  explicit unreachable/non-JSON error sentence. `stores/auth.ts` adds `navigator.locks`
  around refresh, BroadcastChannel cross-tab invalidation, and SSR-safe cookie access.
- `useBuyerJourney.ts` re-derives a journey model from status strings in the client,
  duplicating server knowledge (`JOB_PROGRESS`, `QUOTE_REACHED`, `PAID_REACHED`
  hard-coded arrays).
- Quote card/next-step logic is duplicated across `shared/job-actions.ts`,
  `shared/next-step.ts`, `shared/quote-card.ts`, `shared/next-action-item.ts`,
  `shared/printer-stage.ts`, `shared/job-status.ts`.

### 3.4 Evidence of UI/API mismatch

- The public marketing copy claims "Printy holds the money in escrow" and "You confirm you
  received it. Then everyone gets paid." (`app/pages/index.vue` stages array). The server
  releases payouts at `ready` or `completed`
  (`jobs/payout_services.py:19`), not on delivery confirmation, and there is no escrow
  product. The UI's own audit reached the same conclusion
  (`results.txt`, claim 5, "CONTRADICTED as an absolute rule").
- The UI links `/app/printer/...` while the API route family is `/api/shop/...`,
  `/api/dashboard/production/...` and `/api/job-assignments/...` — three aliases for the
  same capability set, documented as intentional compat in the API README.
- `shared/` contains both `workflow/printy.ts` and `workflow/pricing.ts` plus
  `stores/workflow.ts`, mirroring the backend's *demo* state machine, so the UI can render
  two workflows. **Observed**; no active page imports the workflow store except the
  archived tree (**Inference** from grep of `import` statements in active pages).

### 3.5 Accessibility and responsiveness (Observed, limited)

- Semantic basics are present in the active pages I read: `<main>`, `<h1>`, form labels via
  a shared `Field` component, `aria` usage in `StatusBadge`/`UiAlert` (sampled).
- No automated a11y test exists (`package.json` has no axe/pa11y dependency; no
  `test_*a11y*` file).
- Mobile breakpoints exist throughout; the UI's own QA ran at 390 px and 1440 px
  (`report.md`).

---

## 4. Active vs archived vs experimental (Observed)

| Area | Classification | Evidence |
| --- | --- | --- |
| `jobs`, `quotes`, `payments`, `mpesa_payments`, `accounts`, `shops`, `pricing`, `notifications` | **Active, canonical** | imported by `api/urls.py` views; README "canonical" |
| `api/` | **Active** | all routes |
| `workflow/` app + `/api/workflow/*` | **Experimental/demo** | README: "faithful port of a TypeScript demo… not the source of truth"; `test_b51b_printer_leaks.py` exercises it for leaks, i.e. it is a liability |
| `production.ProductionOrder` | **Compatibility mirror** | README: kept in sync by `jobs/*_services.py`; "never derive money or authoritative status from it" |
| `client_calculator` | **Active but overlapping** with `calculator/*` routes and `quotes.CalculatorDraft` | route list contains `calculator/*`, `client-calculator/`, `public/calculator/*` |
| compat route aliases (`client-jobs-compat`, `tracked-jobs` ×4, `public/job/<token>` vs `managed-jobs/public/<token>`) | **Transitional** | README says intentional; 280 routes for ~120 capabilities |
| `_verify_*.py` at repo root, `jobA_*.json` fixtures, `forensic_creds.json` | **Dead scratch** | README housekeeping note; `.gitignore` |
| UI `_archive/**` | **Dead** | excluded by `nuxt.config.ts` `ignore` |
| UI `qa/`, `qa-artifacts/`, `figma-export/` | **Artifacts** | not built |

**Inference:** roughly a quarter of the API route surface is aliases or a demo engine, and
roughly 40% of the UI source tree is archived. The active product is materially smaller
than the repository suggests.

---

## 5. Branch situation

Both sources have many long-lived branches. Ahead/behind counts against `main`
(`git rev-list --left-right --count main...branch`):

- `printy_api`: `phase2-launch-blockers` +87, `fix/backend-qa-bugs` +44,
  `arena/9db94b23-printy-api` +50, `fix/remaining-backend-qa` +28,
  `feat/order-handoff-timeline` +8, `arena/81698702-printy-api` +4/−1.
- `printy_ui`: `phase2-launch-blockers` +161, `design-adoption` +128,
  `arena/566008f7-printy-ui` +87, `arena/9b3b9e6e-printy-ui` +84,
  `feat/job-detail-workspaces` +79, `figma-export` +79.

Two consequences:

1. **`main` is not the tip of development.** Substantial work (87/161 commits on
   `phase2-launch-blockers`) is unmerged. Any claim of "current behaviour" must name the
   revision. I audited `main` at the SHAs above.
2. The breadth of unmerged work is itself evidence that the architecture makes change
   expensive: parallel branches touching pricing, visibility and workflow all diverge.

---

## 6. Business operations traced end to end (Observed)

**Customer accepts a quote** → `POST /api/quotes/<id>/accept/` →
`quotes/acceptance.py:accept_quote_for_payment` → validations (actor, status, expiry,
`price_updated`) → supersede siblings → freeze `QuoteFinancialSplit` → create
`payments.Payment(pending)` + `MpesaSTKRequest` lifecycle → response carries payment id.

**Payment confirmed** → Daraja → `/api/payments/mpesa/callback/` (shape dispatch) →
`callback_security` gate → `handle_stk_callback` (`payments/services.py:846`) →
`mark_payment_paid` → `create_managed_job_from_payment` → `on_commit` dispatch
`JobAssignment` → notifications/order events. Failure path → `needs_review` + operator
resolution.

**Artwork** → upload (`/api/managed-jobs/<id>/files/artwork/`) → manager review →
proof upload → approve/reject (`/api/job-files/<id>/{approve,reject,request-revision}/`) →
`print_ready`. Artwork satisfaction gates printing
(`jobs/artwork_workflow.py:artwork_satisfied`).

**Production** → `POST /api/job-assignments/<id>/advance/` (one-action stage machine,
`jobs/printer_workflow.py`), each advance writing `JobEvent`; undo allowed for two minutes
(README).

**Delivery** → printer/manager marks dispatched with a handover code
(`jobs/handover.py`, 6 chars, hmac compare, 5 attempts then lock) → buyer confirms with the
code → job `completed` → release becomes allowed → ops releases payouts from the frozen
split.

**Where the invariants live:** money in `pricing/services/platform_fee_policy.py`;
visibility in `api/visibility.py` + `*_actor_serializers.py`; transitions in
`jobs/workflow.py` (`TRANSITION_OWNER_RULES`) and `jobs/printer_workflow.py`; payment
truth in `payments/services.py`. There is no single module that owns "the order".

---

## 7. Documented claims contradicted by code

| Claim (source) | Reality (observed) |
| --- | --- |
| "Payment is held in escrow until delivery is confirmed" (marketing copy) | Release allowed at `ready` **or** `completed` (`jobs/payout_services.py:19`); manual; no escrow product |
| "Nothing is dispatched before payment clears and artwork is approved" (README) | True for the managed path; but `quotes/direct_shop_submission.py` creates a quote + payment from the public calculator and `ProductionOrder`/`shop/*` routes remain, so a second intake path exists. Both gate on the same services (**Inference**: no direct bypass found, but two entry points must be kept in sync) |
| "Server owns the workflow; frontend renders what it receives" (README) | The UI re-derives journey stages from raw status strings (`useBuyerJourney.ts`) and holds its own stage arrays |
| Quote expiry "7 days" (UI legal copy) | Default 48h (`quotes/guardrails.py:22`); the UI audit already flags this |
| "Full refund if you cancel before production" (legal copy) | No refund service; `refunded` is a state that an operator sets manually. The UI audit flags this too |
| Admin access is "logged" (legal copy) | No audit log of admin data access was found in the modules read; `JobStatusEvent`/`JobEvent` log job mutations only |
| KRA PIN / ID documents collected (legal copy) | No such fields in `accounts`/`shops` models |

These are not minor: three of them are **customer-facing money or privacy promises** that
the system cannot keep. They are recorded as requirements in
`03_FEATURE_DECISION_MATRIX.md` and `05_NEW_PRODUCT_SPECIFICATION.md`.

---

## 8. Unresolved questions and review limits

1. **No Django runtime was executed.** The container has no PostgreSQL, and the review was
   time-boxed. All backend statements are static-analysis findings. Legacy performance was
   therefore **not measured** (see `07_PERFORMANCE_STRATEGY.md` §2 for the blocker and the
   attempted remedy).
2. **M-Pesa live behaviour is unverified.** The callback gate, amount verification,
   `needs_review`, and stub gating are read from code. I could not confirm Daraja's
   production contracts, settlement timing, reversals or B2C payout mechanics. Treated as
   hypotheses, never as facts.
3. **Actual fee policy in force** is a database row (`PlatformFeePolicy`); defaults are in
   the model. Which policy the live site uses is unknown → recorded as an open business
   question.
4. **Whether managers are employees or independent brokers** is not expressed anywhere in
   code. It matters for withholding tax, employment liability and the meaning of "payout".
   Open question, flagged in `02_PRINTY_BUSINESS_DISCOVERY.md`.
5. **Legal status of holding customer funds** (escrow vs payment facilitation) is not
   evidenced. The rebuild must not claim escrow.
6. The UI's `qa/` and `results*.txt` files are operator-authored notes, not machine logs;
   I used them only as leads and re-verified every claim I repeated.

---

## 9. Coverage statement

Reviewed in depth: money, quoting/versioning/acceptance, payment verification, roles and
object access, files, assignment, delivery, notifications, deployment, UI routing/auth/api
client, and the archived/demo split. Reviewed by sampling only: catalog/inventory pricing
internals, SEO/analytics views, admin ops dashboards, the `services/engine` package, the
`workflow` app internals, and most Vue components. Not reviewed at all: `templates/`,
locale catalogues, `figma-export/`, `qa-artifacts/`.

Nothing in this document is asserted beyond that coverage. Where the rebuild diverges, the
divergence is justified in `03`–`06`.
