# 03 — Feature Decision Matrix

**Legend.** `PRESERVE` keep behaviour (re-implemented on the new architecture) ·
`IMPROVE` keep the capability, change the design · `SIMPLIFY` keep a smaller version ·
`REPLACE` same problem, different mechanism · `REMOVE` drop it · `INVESTIGATE` needs
evidence or a policy decision before building.

Columns: **ID** · **Capability** · **Legacy evidence** · **Decision** · **Rationale** ·
**Consequence** (what breaks or is lost if we do this).

Capability IDs are stable and are traced through `05`, `08` and `10`.

---

## A. Customer capabilities

| ID | Capability | Legacy evidence | Decision | Rationale | Consequence |
| --- | --- | --- | --- | --- | --- |
| CUS-01 | Register, verify email, sign in, sign out, reset password | `accounts/views.py`, `accounts/test_registration_*`, UI `pages/sign-up.vue`, `stores/auth.ts` | **IMPROVE** | Email verification and case handling took many patches (`test_login_email_case`, `normalize_user_emails`). Rebuild uses one canonical email normalisation at the DB boundary (unique on `lower(email)`). | Users who rely on mixed-case email logins are unaffected; admin repair commands are unnecessary. |
| CUS-02 | Public instant price estimate | `/api/calculator/public-preview/`, UI `pages/index.vue` | **IMPROVE** | Keep the acquisition hook. Server computes; browser never sees shop identity or internal financials (`api/visibility.py:89`). New version returns a range + "get exact quote" because a rate card cannot price every bespoke job. | Losing "exact price without a human" for jobs outside the rate card — acceptable; the legacy UI already degrades to "request a quote" (BUG-010). |
| CUS-03 | Requirements capture (spec, qty, sides, colour, paper, finishing, deadline, delivery) | `quotes/models.py:QuoteRequest`, `QuoteItem`, UI `pages/app/buyer/new.vue` | **SIMPLIFY** | Legacy spans `CalculatorDraft`, `QuoteRequest`, `QuoteItem`, drafts, guest drafts, PDFs. New model: one `requests` aggregate with typed spec JSON validated by a shared schema, one draft state. | Guest drafts and PDF briefs deferred (see CUS-16, CUS-17). |
| CUS-04 | Choose a manager or accept Printy's assignment | `intake/recommended-managers/`, `public/print-managers/recommended/`, `assigned_manager` | **SIMPLIFY** | Manager choice is the trust decision; keep it. Drop recommendation scoring, public manager profiles and "locked managers" (`buyer/locked-managers/`) which exist to prevent double-booking a manager for the same request. | Managers lose a marketing surface; the request flow stays one click. |
| CUS-05 | Receive a versioned quote | `quotes.QuoteVersion` (`IMMUTABLE_FIELDS`), UI `pages/q/[token].vue` | **PRESERVE** | Best-designed part of the legacy system. Rebuild makes the accepted version the contract with a SHA-256 terms hash. | None. |
| CUS-06 | Negotiate / ask questions / counter-offer | `client/responses/<id>/{reply,acknowledge,reject,accept}/`, `quotes/messaging.py` | **SIMPLIFY** | Legacy has three parallel "response" pathways (client responses, quote request messages, job messages). Rebuild: one thread per request + explicit counter-offer that the manager must answer with a new version. | Losing free-form "acknowledge date" states; those were an implementation artefact of mutable quotes. |
| CUS-07 | Accept / reject / let expire, with stale-price protection | `quotes/acceptance.py:29-100`, `price_updated` guard at `:68`, `DEFAULT_QUOTE_EXPIRY_HOURS = 48` | **PRESERVE** | Correct and hard-won. Rebuild adds optimistic concurrency (`expected_version`) so two tabs cannot both accept. | None. |
| CUS-08 | Pay by M-Pesa STK push | `payments/services.py:509+`, `/api/payments/stk-push/`, `/api/payments/mpesa-callback/` | **REPLACE** | Keep the capability; replace the trust model. New: provider-agnostic `payment_attempts` + evidence table, HMAC-signed simulator in dev, **hard fail-closed in production when no live credentials/verification exist**. | Live M-Pesa needs configuration and verification before launch (documented in `06` §7, `08` gate G3). Until then production payment is disabled by design, not silently stubbed. |
| CUS-09 | Truthful payment status | `payments/states.py` | **PRESERVE** | "Only a verified provider confirmation is *Paid*" must survive as an invariant with a test per state. | None. |
| CUS-10 | Upload artwork, see review outcome, re-upload | `jobs.JobFile`, `JobFileStatus`, `jobs/artwork_workflow.py` | **IMPROVE** | Legacy allows 50 MB, `.ai/.eps` and has no scanning; downloads are authenticated per file. Rebuild: private storage, per-file access grants, magic-byte sniffing, explicit `quarantined` state with a documented scanning hook, immutable versions. | File type support narrowed initially (pdf/png/jpg); `.ai/.eps` deferred with a clear message. |
| CUS-11 | Track the job: current stage, next action, ETA | `jobs/buyer_tracking.py`, `/api/dashboard/client/tracked-jobs/`, UI `pages/track*`, `useBuyerJourney.ts` | **IMPROVE** | Server already projects stage; UI re-derives it. Rebuild returns `stage`, `next_action`, `stage_started_at`, `eta` computed once, and the UI never maps status strings. | The UI cannot invent stages — deliberate. |
| CUS-12 | Confirm receipt with a handover code | `jobs/handover.py` (6 chars, normalised compare, 5 attempts, lock) | **PRESERVE** | Strong, simple, test-backed control. Rebuild adds rate-limit + audit + ops unlock. | None. |
| CUS-13 | Message the manager about a job | `quotes/messaging.py`, `jobs/messaging.py` | **SIMPLIFY** | One thread per request, extended to the job; no per-role message visibility matrix. | Losing "delivery evidence" as a message attachment type — it becomes a file record. |
| CUS-14 | Notifications (in-app + email) | `notifications/` (template + params rendered per role), SMTP settings | **IMPROVE** | Keep the render-per-audience idea; add a durable outbox with retry so a provider outage cannot silently lose an email. | Requires an outbox worker (in-process, DB-backed). |
| CUS-15 | Order history and reorder | `/managed-jobs/<id>/reorder/`, UI `ReorderButton.vue` | **PRESERVE** | Cheap, high-value retention. | None. |
| CUS-16 | Signed-out client portal with OTP (client has no account) | `clients/` app, `ClientLink`, `ClientOtp`, `/client/[token]`, `clients/test_law_10_4_to_10_6.py` | **INVESTIGATE → DEFER** | Materially different product (manager-created clients without accounts). Rebuilding it properly needs SMS/WhatsApp delivery, which is unavailable and unverified. | **Consequence:** the build supports registered customers only. A manager cannot yet serve a walk-in client without creating an account. Documented as the top parity gap (PAR-01) with the manual workaround (manager creates the request, customer registers, request is linked). |
| CUS-17 | Guest calculator draft → claim on sign-up | `calculator/guest-drafts/`, `calculator/drafts/claim/` | **DEFER** | Nice funnel optimisation, not required for the core journey. | Guest estimates are lost on navigation. Acceptable. |
| CUS-18 | Attach a brief/PDF to a request | `QuoteRequestAttachment`, `draft_pdf.py` | **DEFER** | Only needed once artwork handling is mature. | Customer can describe in text and upload artwork after accepting. |

---

## B. Manager capabilities

| ID | Capability | Legacy evidence | Decision | Rationale | Consequence |
| --- | --- | --- | --- | --- | --- |
| MGR-01 | Onboard, verify, publish a profile | `accounts.UserProfile.manager_*`, `profiles/me/manager-profile/`, `join/manager` | **SIMPLIFY** | Verification is a manual ops decision (`manager_verified` boolean, no KRA/ID fields). Rebuild: `verification_status` enum + audit + reason. Drop public profiles and photos. | No public manager directory. |
| MGR-02 | Own client relationships (`origin_manager`), add a client | `UserProfile.origin_manager` (immutable), `clients/services/managed_clients.py` | **SIMPLIFY** | Keep the origin concept (it drives the fee waiver). Drop invites/claims and multi-manager relationships. | A client belongs to one origin manager; reassignment is an ops action. |
| MGR-03 | Build a quote from shop rate cards | `services/production_matching.py`, `services/pricing/mvp_rate_card.py`, `rate_card_resolver.py` | **IMPROVE** | Legacy rate cards are a 1,000-line maze of presets and overrides. Rebuild: a small, explicit rate card (paper cost per sheet, print per side, finishing, minimum charge, setup) + one resolver used by preview, quote and shop view. | Losing preset auto-derivation rules; managers must set explicit numbers (with sensible defaults seeded). |
| MGR-04 | Markup with tier caps and fee preview | `pricing/services/platform_fee_policy.py`, `manager-money/preview/` | **PRESERVE** | The guardrails (min markup, max client price, capped commission) prevent both gouging and fee-negative splits. Re-implemented with a versioned policy row snapshotted on each quote. | Changing policy later does not retro-change quotes — intended. |
| MGR-05 | Source and assign a shop | `partner/production-matches/`, `dashboard/partner/quotes/<id>/shop-options/`, `dispatch` | **IMPROVE** | Keep capability filtering (size, stock, finishing). Rebuild makes assignment an explicit `offers` flow the shop accepts/declines, with offer expiry. | Shops can decline; manager waits or picks another. That is more honest than auto-assign. |
| MGR-06 | Review artwork and proof, approve or request changes | `jobs/file_services.py:548-700`, `dashboard/manager/jobs/<id>/proof-approval/` | **PRESERVE** | Correct gate: production needs approved artwork. | None. |
| MGR-07 | Track progress, approve quality, coordinate dispatch | `jobs/printer_workflow.py`, `delivery_services.py` | **PRESERVE** | Manager is accountable for the customer; they need stage control and dispatch input. | None. |
| MGR-08 | See earnings and payouts | `manager-money/*`, `payouts/mine/` | **SIMPLIFY** | Read-only earnings projection from frozen splits + payout status. No ledger re-computation. | No downloadable statements (deferred). |
| MGR-09 | Maintain market rate intelligence | `partner/market-rates/`, `partner_market_rates.py` | **REMOVE** | Unused by the core journey; requires cross-shop data aggregation that increases leak risk. | Managers keep their own rate cards. |
| MGR-10 | Public "verified manager" recommendations | `public/print-managers/featured|recommended/`, `marketing/ManagerCards.vue` | **DEFER** | Good acquisition surface, needs supply quality first. | Homepage shows value proposition without named managers. |
| MGR-11 | Client identity before payment | `accounts/services/client_visibility.py` (first name only until paid, origin exception) | **PRESERVE** | Strong privacy rule; proven by tests. Rebuild centralises it in the projection policy. | Managers cannot phone a marketplace customer pre-payment; contact happens in-app. |
| MGR-12 | Offline / own-shop claim flows | `quotes/offline-claim/`, `app/offline-claim.vue` | **REMOVE** | A parallel onboarding path with its own states; no evidence of use in the core journey. | One intake path only. |

---

## C. Printer capabilities

| ID | Capability | Legacy evidence | Decision | Rationale | Consequence |
| --- | --- | --- | --- | --- | --- |
| PRT-01 | Onboard, verify, set a rate card, go live | `shops/`, `rate-wizard/*`, `complete_shop_rate_card_setup`, UI `pages/app/printer/{setup,rates,shop}.vue` | **SIMPLIFY** | Keep: business name, contact, capabilities (max sheet size, GSM range, finishing offered), rate card, explicit "go live". Drop wizards with per-step persistence and preset reconciliation. | Shop appears in matching only after explicit go-live. |
| PRT-02 | Receive scoped assignments only | `jobs/visibility.py`, `api.visibility` forbidden keys, `test_b51b_printer_leaks` | **PRESERVE** | Non-negotiable: no customer identity, no retail price, no margin. | None. |
| PRT-03 | Accept / decline an offer | `job-assignments/<id>/{accept,reject}/` | **PRESERVE** | Supply honesty. Rebuild adds expiry and reason codes. | Manager must handle declines (UI exposes it). |
| PRT-04 | One-action production stage updates + undo | `jobs/printer_workflow.py`, `job-assignments/<id>/{advance,undo}/`, `test_printer_stage_advance.py` | **IMPROVE** | Keep the one-button model. Rebuild: explicit command with `expected_revision` (optimistic concurrency), idempotency key, and an append-only event journal; undo becomes a compensating event with a time window. | Shops on stale screens get a safe "refresh" instead of a silent overwrite. |
| PRT-05 | Open the artwork they must print | `GET /api/job-files/<id>/download/`, `get_visible_job_files_for_actor` | **PRESERVE + fix** | The UI's own audit reported a 401 for printers (`report.md` N5). Rebuild grants access by assignment scope, tested. | None. |
| PRT-06 | Record dispatch + handover code | `delivery_services.py`, `jobs/handover.py` | **PRESERVE** | Necessary for delivery proof. | None. |
| PRT-07 | See payout owed and work history | `payouts/mine/`, `dashboard/production/payments/` | **SIMPLIFY** | Show assignment payout + payout status only, never the client total. | No statements export. |
| PRT-08 | Manage paper stock / machines inventory | `inventory.Machine`, `inventory.Paper`, `paper-stock/` | **DEFER** | Matching can use declared capabilities instead of live stock counts. | No stock-aware matching; manager confirms availability in the offer. |
| PRT-09 | Opt into speed tiers / odd hours | `ShopSpeedTierOptIn`, `ShopTimeWindowOptIn`, `TimeWindowRule`, `PublicHoliday` | **SIMPLIFY** | Keep a single speed-tier multiplier the shop opts into; drop odd-hours windows and holiday calendars until there is demand evidence. | No odd-hours pricing (documented, PAR-06). |
| PRT-10 | Sub-shop / partner-produced work | `production.ProductionOrder`, `topology_type` values | **REMOVE** | Speculative. | None; a shop that outsources is out of scope. |

---

## D. Administration / ops

| ID | Capability | Legacy evidence | Decision | Rationale | Consequence |
| --- | --- | --- | --- | --- | --- |
| ADM-01 | Manage accounts and roles | Django admin (`accounts/admin.py`), `repair_user_roles` command | **IMPROVE** | Rebuild exposes a minimal role/verification console instead of relying on a framework admin. | Fewer surfaces, less accidental power. |
| ADM-02 | Verify managers and shops | `manager_verified`, admin actions | **PRESERVE** | Manual, audited. | None. |
| ADM-03 | Oversee transactions, hold and release payouts | `admin/payouts/`, `payouts/release/`, `payout_hold`, `record_payout_failure` | **PRESERVE** | The only money-moving action stays human, audited, idempotent. | None. |
| ADM-04 | Configure fee policy | `PlatformFeePolicy` (admin-editable), `FeeWaiver` | **PRESERVE (versioned)** | Policy changes must not mutate accepted quotes. Rebuild snapshots the policy on each quote. | Ops must publish a new version rather than editing in place. |
| ADM-05 | Audit privileged actions | partially: `JobStatusEvent`, `JobEvent`; **no admin data-access log** (flagged in `results.txt` claim 42) | **ADD** | Required for a money platform. | New `audit_log` table + every ops action. |
| ADM-06 | Reporting | `admin/reporting/`, `analytics_views.py`, `admin_dashboard.py` | **SIMPLIFY** | Five counters that ops actually uses (jobs by stage, GMV, fee, payout due, disputes). | Loss of ad-hoc analytics; deferred. |
| ADM-07 | Dispute intake and adjudication | `ManagedJobExceptionStatus.DISPUTE_OPEN`, `admin/disputes/` (list only) | **INVESTIGATE → PARTIAL** | No decision model, no SLA. Rebuild implements open/acknowledge/resolve with a decision record and audit, but no automated refunds. | Dispute adjudication policy still needs an owner decision. |
| ADM-08 | Manual refunds | `Payments` refunded state only, no service | **INVESTIGATE → DEFER** | Requires provider reversal semantics that cannot be verified here. | No in-product refunds. Documented, with the ops workaround (record an off-platform refund + hold payouts). |
| ADM-09 | Needs-review payment resolution | `payments/review_resolution.py`, audited override reason | **PRESERVE** | Correct handling of provider ambiguity. | None. |
| ADM-10 | Custody / dispute dashboards, custody bar UI | `admin/custody/`, `AdminCustodyBar` | **REMOVE** | Ornamental; the archived UI components are dead code. | None. |

---

## E. Platform and technical capabilities

| ID | Capability | Legacy evidence | Decision | Rationale | Consequence |
| --- | --- | --- | --- | --- | --- |
| PLT-01 | Money invariant and single rounding point | `common/money.py`, `_split_amounts` residual fee, `whole_kes` | **PRESERVE (strengthen)** | Add DB `CHECK` constraints so a bad split cannot be stored. | Slightly stricter writes; no legacy data migration concerns (fresh DB). |
| PLT-02 | Immutable accepted terms | `QuoteVersion.IMMUTABLE_FIELDS`, `QuoteFinancialSplit` frozen | **PRESERVE** | Rebuild stores a canonical JSON snapshot + SHA-256 hash at acceptance. | None. |
| PLT-03 | Per-role field projection | `api/visibility.py`, `*_actor_serializers.py` (4 overlapping layers) | **REPLACE with one policy** | One declarative field policy per resource × actor, exhaustively tested. | Requires discipline: every serializer must consume the policy (enforced by a test that walks the route table). |
| PLT-04 | Provider callback authenticity | `payments/callback_security.py` | **PRESERVE** | Secret + IP allowlist + known reference + fail-closed. Re-implemented for the simulator with HMAC signatures. | Live Daraja needs its own adapter and re-verification. |
| PLT-05 | Demo workflow engine (`workflow` app, `/api/workflow/*`) | 15 models, own serializers, camelCase API, `seed_workflow` | **REMOVE** | It is explicitly not the source of truth, and it leaked buyer data in a test (`test_b51b_printer_leaks.py` exercises it). | Nothing in the core journey uses it. |
| PLT-06 | `production.ProductionOrder` mirror | kept in sync by `jobs/*_services.py` | **REMOVE** | A compatibility display layer is a second source of truth in practice. | Shop-facing views read the job directly. |
| PLT-07 | Compat URL aliases | ~40 alias paths (`client-jobs-compat`, 4× tracked-jobs, dual public job paths) | **REMOVE** | Fresh frontend, no back-compat obligation. | None; the new web app targets one canonical API. |
| PLT-08 | Multiple pricing engines | `services/pricing/{engine,quote_engine,marketplace_pricing,calculator_preview,large_format,booklet}.py` | **REPLACE with one** | One pricing module: rate card → production cost → speed → markup → split. Bespoke calculators deferred. | Large-format/booklet calculators not in v1 (PAR-07). |
| PLT-09 | Speed tiers | `SpeedTier`, `speed_tiers.py`, "higher of tier/window, never product" | **SIMPLIFY** | Keep multiplier tiers with explicit tier entry and ETA; drop odd-hours. | No overnight pricing. |
| PLT-10 | Notifications templating per role/language | `notifications/` template+params, `render_notification` | **SIMPLIFY** | Keep render-at-read; one English catalogue, Kiswahili deferred. | Bilingual claim dropped from the product. |
| PLT-11 | Background jobs | management commands + cron + `on_commit` | **IMPROVE** | Durable outbox + idempotent sweep tasks, run by a worker process; state lives in the DB so a crash recovers. | Needs a worker in deployment (documented). |
| PLT-12 | SEO / sitemap / analytics endpoints | `seo_views.py`, `analytics_views.py`, `plugins/analytics-tracking.client.ts` | **REMOVE from API** | Marketing concern; the API should not own SEO payloads. | Sitemap becomes a static file in the web app. |
| PLT-13 | UTM attribution on requests | `quotes/traffic_source.py`, `traffic_source` model fields | **PRESERVE (minimal)** | Cheap and useful: store `utm_source/medium/campaign` on the request, first touch only. | None. |
| PLT-14 | Throttling by trusted client IP | `common/throttling.py`, `common/client_ip.py` | **PRESERVE** | Correct handling of `X-Forwarded-For`, per-IP and per-code limits on tracking lookups. | Requires `TRUSTED_PROXIES` config in production. |
| PLT-15 | File malware scanning | none in legacy; `MEDIA_ROOT` local disk | **ADD (documented hook)** | A print marketplace accepts arbitrary PDFs from customers. Rebuild quarantines on upload, sniffs magic bytes, enforces size caps, serves only via authorised streams, and exposes a `scan` hook that is **disabled and clearly marked** until a scanner is provisioned. | Files are not virus-scanned in this build; documented as a production gate (G5). |
| PLT-16 | Audit of privileged actions | partial job events, no admin access log | **ADD** | Money and privacy. | Extra write per admin action. |

---

## F. Decisions that reduce scope (and why that is safe)

Removed or deferred: the demo workflow engine, the production mirror, ~40 alias routes, five
pricing calculators, public manager marketing, market-rate intelligence, inventory counts,
odd-hours pricing, OTP client portal, guest drafts, refunds, exports, multilingual.

Each of these is either (a) provably unused by the core journey, (b) dependent on a
capability that cannot be verified in this environment (SMS/WhatsApp, live M-Pesa),
or (c) a policy decision that belongs to the owner, not to an engineer.

The capabilities that carry **money, privacy or production correctness** are all preserved:
versioned quotes, frozen splits, verified payments, artwork gating, scoped assignment,
handover-code delivery, audited payout release, and three-way data projection.
