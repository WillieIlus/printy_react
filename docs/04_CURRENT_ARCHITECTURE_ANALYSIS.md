# 04 — Current Architecture Analysis

Scope: `printy_api` @ `4096835` and `printy_ui` @ `73e6759`. Findings are labelled
Observed / Test-backed / Inference as in `01`.

---

## 1. System shape today

```
Browser (Nuxt 4 SPA/SSR, 32 active pages, 17 Pinia stores)
   │  ofetch wrapper (shared/api.ts), cookies hold JWT access+refresh
   ├── Nitro dev proxy /api/** ──▶ Django :8000 (dev only)
   └── https://api.printy.ke/api  (prod, CORS allowlist)

Django 5.2 + DRF 3.16 (single process group behind nginx/gunicorn)
   ├── api/            HTTP surface (36.7k LOC): views, serializers, permissions,
   │                   visibility, dashboards, admin ops, SEO, analytics, throttling
   ├── quotes/ jobs/   canonical domain (41.5k LOC) with four status vocabularies
   ├── pricing/ services/pricing/  pricing engines and policy
   ├── payments/ mpesa_payments/   payment intent, STK, callbacks, B2C adapter
   ├── accounts/ shops/ clients/   identity, tenancy, unregistered-client portal
   ├── notifications/  template+params rendered per role at read time
   └── workflow/       second state machine (demo, exposed at /api/workflow)

PostgreSQL (single instance) + Redis cache (production) + local MEDIA_ROOT
cron: expire_quotes, payout retries, reconciliation reports
Daraja (Safaricom) for STK push and (module present) B2C payout
SMTP for email
```

Deployment: one Ubuntu host, gunicorn + nginx, `scripts/deploy.sh` with `flock`,
fail-fast steps and a health probe (`scripts/deploy.sh`, `docs/PRODUCTION_DEPLOYMENT_RUNBOOK.md`).
No containerisation, no queue, no object storage. **Observed.**

---

## 2. Where the complexity actually comes from

Not from scale. 157k lines of Python serve roughly 120 distinct capabilities behind 280
routes. The amplification comes from five structural decisions:

### 2.1 The domain has no single owner

An "order" is spread over `QuoteRequest`, `Quote`, `QuoteVersion`, `QuoteFinancialSplit`,
`Payment`, `MpesaPayment`, `ManagedJob`, `JobAssignment`, `ProductionOrder`, `JobFile`,
`JobEvent`, `OrderEvent`, `ManagedJobPayout`. Four separate status vocabularies describe
the same journey (quotes, jobs, assignment, payment), and the mapping layer
(`payments/states.py`) is needed only because they disagree.

*Consequence:* every feature touches 4–8 models and 2–4 apps. The repository has 75
migrations for what is conceptually ~25 entities, several of them "alter field / add field"
repairs.

### 2.2 The marketplace and the managed service are both implemented

The code carries two business models simultaneously:

- **marketplace_legacy** topology: a customer posts a request, shops quote, customer picks
  (`quotes/models.py` `Quote.shop` required; `/shops/<slug>/incoming-requests/`,
  `shop/responses/...`, `QuoteShareLink`, `shop/requests/`).
- **managed** topology: a manager owns the relationship, sources a shop, quotes on their
  behalf (`ManagedJobTopologyType`, `assigned_manager`, `production_option`,
  `direct_shop_submission.py`).

`api/visibility.py` defines `TOPOLOGY_MARKETPLACE_LEGACY` and `TOPOLOGY_MANAGED` precisely
because both must be supported at once. That decision doubles the permission and
serializer surface.

**Inference:** the product pivoted from "shops quote customers" to "managers own customers"
and never removed the first model. Most of the "printer leak" and "quote access" test
suites are guarding the seam between the two.

### 2.3 Authorization is implemented four times

| Mechanism | Example | Failure mode |
| --- | --- | --- |
| DRF permission classes | `api/permissions.py:24-238` | per-view; easy to forget on a new view |
| Per-actor serializers | `quotes/quote_actor_serializers.py`, `jobs/managed_job_actor_serializers.py`, `payments/payment_actor_serializers.py` | field drift between serializers |
| Key-stripping projection | `api/visibility.py:185 strip_forbidden_keys` | string-key based; nested/bulk payloads need manual care |
| Ad-hoc scope helpers | `jobs/visibility.py`, `jobs/views.py:1297 _can_access_managed_job` | duplicated logic with different rules |

Because all four must agree, a new endpoint is safe only if it remembers all four. The
legacy repo's own audit documents repeated leaks (`test_b51b_printer_leaks.py`,
`test_visibility_step5.py`, `test_manager_client_privacy_before_escrow.py`). The tests are
doing the job an architecture should do.

### 2.4 Money is Decimal everywhere and constrained in one place

Money is stored as `DecimalField(max_digits=12, decimal_places=2)` across many models;
whole-shilling rounding happens at the split service; M-Pesa requires whole KES. There is
no database constraint tying `client_total = shop_payout + manager_payout + printy_fee`;
the invariant lives in `pricing/services/platform_fee_policy.py:190-204` and a management
command (`report_financial_split_anomalies`) that *reports* violations.

**Observed risk:** an admin edit, a data migration, or a new code path can store an
inconsistent split and nothing rejects it. The README treats the invariant as
"load-bearing" but the schema does not.

### 2.5 The UI re-implements the backend's model

- `useBuyerJourney.ts` hard-codes `JOB_PROGRESS`, `QUOTE_REACHED`, `PAID_REACHED`.
- `shared/` contains six overlapping status/next-step modules (`job-status.ts`,
  `next-step.ts`, `quote-card.ts`, `job-actions.ts`, `next-action-item.ts`,
  `printer-stage.ts`).
- The API already returns stage/next-action projections (`jobs/workflow_projection.py`,
  `jobs/quote_next_step.py`); the frontend duplicates them anyway.

*Consequence:* every workflow change must be made twice, and the two definitions drift (the
"escrow until delivery" copy is exactly this class of drift).

---

## 3. Data flows and their weak points

### 3.1 Acceptance → payment → job (the critical path)

```
POST /quotes/<id>/accept/
  ├─ actor / status / expiry / price_updated checks      quotes/acceptance.py:29-100
  ├─ supersede sibling quotes                            :104-106
  ├─ freeze QuoteFinancialSplit                          pricing/.../create_quote_financial_split
  ├─ create Payment(pending) + MpesaSTKRequest           payments/services.py:112
  └─ response
POST /payments/stk-push/ (or managed-jobs/<id>/.../stk-push/)
  └─ Daraja; status processing
Daraja → POST /payments/mpesa-callback/
  ├─ callback_security (secret + IP)                     payments/callback_security.py
  ├─ handle_stk_callback                                 payments/services.py:846
  ├─ mark_payment_paid → verify amount, receipt          payments/services.py:237
  ├─ create_managed_job_from_payment                     jobs/services/managed_job_creation.py
  ├─ on_commit → ensure_job_assignment_for_paid_job      jobs/assignment_services.py
  └─ notifications + order events
```

Weak points (Observed):

1. **Two creation paths reach `ManagedJob`** — payment confirmation and
   `direct_shop_submission.py` (which creates a `Quote` + `Payment` from the public
   calculator). Both must apply the same rules; nothing enforces that except review.
2. **Dispatch happens `on_commit` and can fail silently by design** ("if it fails it logs
   and is repaired by `ensure_job_assignment_for_paid_job()`" — README). A repair function
   is the compensating control for a missing transaction boundary.
3. **Payment verification depends on the callback arriving.** There is a status-query path
   and a stale-request expiry, but no durable polling job with backoff (the `expire_quotes`
   command family has no payment recon sweep of equivalent maturity in what I read).
4. **`needs_review` has a manual exit only.** Correct for safety; bad for throughput.

### 3.2 Artwork gate

`artwork_satisfied()` reads workflow metadata JSON on the job
(`jobs/artwork_workflow.py`), plus `JobFile` rows. State is split between a JSON blob
(`workflow_metadata`) and relational rows, so "is this job's artwork approved?" has two
possible answers. **Observed.**

### 3.3 Payouts

`release_managed_job_payouts` (`jobs/payout_services.py:168`) checks job status ∈ {ready,
completed}, payment confirmed, no hold, then creates `ManagedJobPayout` rows from the frozen
split. Release is manual. Idempotency is by state check, not by a unique key.

---

## 4. Query and performance characteristics (static analysis)

No runtime measurement was possible in this environment (no PostgreSQL; see `07` §2).
What the code implies:

| Concern | Evidence | Implication |
| --- | --- | --- |
| Serializer N+1 | `get_visible_job_files_for_actor` builds querysets with `|` union and `.distinct()`; list endpoints load actor-specific serializers per row | file lists fan out |
| Wide list payloads | 280 routes; several list views serialize full quotes with items, splits, versions | payload size and DB work |
| Denormalised counters | `dashboard/counts/`, `routing_payment_counts_regressions.py` | counts were buggy enough to need regression tests |
| Cache | Redis in production, used for M-Pesa OAuth token (`payments/services.py:449`) and throttles | cache is not used for read models |
| Media | `MEDIA_ROOT` local disk served through Django views | artwork download is a Python-streamed file, not an object store |
| Frontend | 45 pages, 17 stores, duplicate status logic; no route-level code splitting beyond Nuxt defaults | bundle cost grows with stores shared across roles |

**Bottleneck hypothesis (to be tested, not assumed):** the slowest user-visible paths are
(a) manager quote-send, which serializes a quote with items, split, version and shop data,
and (b) job detail with files + events + messages. The rebuild's benchmark plan targets
exactly those endpoints rather than a synthetic micro-benchmark.

---

## 5. Deployment and operability

| Aspect | Current | Assessment |
| --- | --- | --- |
| Compute | single host, gunicorn behind nginx | adequate at current volume; no horizontal scaling story for media or sessions |
| DB | PostgreSQL single instance | fine; no read replica, no PITR evidence in repo |
| Cache | Redis production / locmem dev | acceptable; used narrowly |
| Background | cron + management commands + `on_commit` | fragile: no retries with backoff, no dead-letter, no visible queue depth |
| Media | local disk | no CDN, no private bucket, no lifecycle rules; backup story unclear |
| Config safety | settings raise `ImproperlyConfigured` on unsafe prod config; `MPESA_FORCE_STUB` hard-gated | genuinely good; preserve this posture |
| Deploy | one-command script with lock, health probe, rollback instructions | good for a single host |
| Observability | Django logs, `LOGIN`/payment loggers | no metrics, no tracing, no alerting config in repo |
| Secrets | `.env` on host; `forensic_creds.json` was committed at some point per README | repo hygiene risk |

---

## 6. What the architecture gets right (and must survive the rebuild)

1. **Payment truth is provider-derived.** `payments/states.py` is unambiguous and correct.
2. **Quotes are versioned and immutable once sent.** `QuoteVersion.Immutable` fields are an
   explicit contract.
3. **Money is rounded once, at the boundary, half-up.** `common/money.py` is the right idea
   executed properly.
4. **Three audiences, three truths.** The privacy boundary is designed, not incidental.
5. **The server owns stage derivation.** Even if the UI duplicates it, the intent is right.
6. **The system fails loudly on misconfiguration.** Rare and valuable.
7. **Failure paths were learned in production** — expiry, amount mismatch, forged callback,
   handover lockout, payout failure recording.

---

## 7. Architecture verdict

The legacy system is a **well-defended monolith with no domain spine**. Its rules are
correct but scattered; its model is duplicated; its route surface is inflated by a pivot it
never completed; its frontend reimplements what its API already knows; and its schema does
not enforce the invariant its README calls load-bearing.

The rebuild therefore does not need a different *scale* architecture — it needs a
different *shape*: one domain module with explicit aggregates, one state machine per
aggregate, one money service with database-enforced arithmetic, one projection policy, one
API surface, and one status derivation that both server and client consume.

That is what `06_NEW_ARCHITECTURE.md` specifies.
