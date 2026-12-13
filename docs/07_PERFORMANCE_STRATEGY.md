# 07 — Performance Strategy

Status: **legacy baseline measured** (in-process, SQLite test configuration). New-system
measurements are added in the same units after implementation; where a measurement was
impossible, the blocker is named and nothing is inferred.

---

## 1. What is worth measuring (and what is not)

The product's perceived speed is dominated by five screens, not by every endpoint:

1. Public estimator / landing (first interaction).
2. Sign-in and the first dashboard paint.
3. Manager quote building (live price as a markup changes).
4. Customer order detail (stage, next action, files, messages).
5. Printer assignment detail and the one-action advance.

A 20× improvement claim is only meaningful if one of those has a measured hotspot. The plan
is therefore: **measure the journey, find the statements, fix the statements, remeasure** —
not "make everything faster".

The legacy code's own shape predicts where the cost is: one business operation fanning out
into dozens of ORM statements, and list endpoints serialising a full aggregate per row. The
baseline below confirms the first part.

---

## 2. Legacy baseline (measured)

### 2.1 Method

- **Source:** `printy_api` @ `4096835`, copied to a scratch directory so the read-only
  source stayed untouched. The benchmark file lives only in that scratch copy.
- **Runtime:** Python 3.11, Django 5.2.11, `config.test_settings` (SQLite in-memory, MD5
  password hasher, `MPESA_FORCE_STUB`), Django `APIClient` in-process (no HTTP, no nginx).
- **Workload A — full journey:** the repository's own end-to-end test
  `api/test_manager_quote_flow_e2e.py::test_points_1_to_6_manager_quote_reaches_client_and_paid_escrow`,
  wrapped in `CaptureQueriesContext`. That test drives: manager prices a job with a 50%
  markup → sends to a named client (email outbox) → anonymous public quote read → client
  accepts → manager records an artwork hold → STK push → stubbed provider callback →
  verification. One execution, wall clock + every SQL statement.
- **Workload B — public quote read:** the same fixture's public token endpoint called 30
  times in-process after setup; p50/p95 computed over those 30 calls, SQL statements
  counted across all 30 and divided.
- **Cache state:** warm (test process, SQLite in-memory, no external cache).
- **Command:** `python -m pytest bench_measure.py -q -s`.

### 2.2 Results

| Metric | Legacy result |
| --- | --- |
| Full manager→client→accept→pay journey, wall clock | **211.1 ms** |
| SQL statements for that journey | **289** |
| Public quote read (`/api/q/<token>/`) p50 | **7.00 ms** |
| Public quote read p95 | **8.44 ms** |
| SQL statements per public quote read | **9.07** |
| Public quote payload | **568 bytes** |

### 2.3 Interpretation (careful, not overclaimed)

- 289 statements for one journey is **~48 statements per business step**. That is not a
  database problem; it is a model-boundary problem. The journey touches `ManagerCalculatorQuote`,
  `Quote`, `QuoteRequest`, `QuoteFinancialSplit`, `QuoteVersion`, `EmailOutbox`, `Payment`,
  `ManagedJob`, `JobAssignment`, `Notification`, `OrderEvent` and more, each re-fetched by
  related-object access.
- 7 ms p50 for a small read is acceptable in absolute terms **in-process**; over a network
  with TLS and a real database it will be materially higher, and the 9 statements per read
  are avoidable for a projection that returns 568 bytes.
- **No claim is made about a speedup.** The legacy numbers are a reference point for the
  same workload on the new stack.

### 2.4 What could not be measured on the legacy system, and why

| Metric | Blocker |
| --- | --- |
| Over-the-network API latency (real HTTP, TLS, proxy) | No runnable deployment; no PostgreSQL; no credentials. In-process numbers are the honest substitute |
| Browser metrics (LCP, INP, TBT), JS bundle size | No `yarn install`/build was attempted on the legacy Nuxt app within the review budget, and its `node_modules` is absent. Not inferred |
| Concurrent capacity / throughput | Requires a server process and a database with connection pooling; unavailable |
| Query *time* by statement | SQLite in-memory timings are dominated by Python ORM overhead; a breakdown would mislead |
| Production dataset sizes | Unknown; the repositories contain no production data |

These remain **unverified**; `10_PARITY_AND_VALIDATION.md` records them as such.

---

## 3. New system: benchmark method (reproducible)

The same workloads, expressed as scripts in `scripts/bench/`:

| Benchmark | Command | Units |
| --- | --- | --- |
| API journey (request → quote → accept → pay via simulator → artwork → assignment → advance → dispatch → confirm) | `yarn bench:journey` | total wall ms, per-step ms, SQL statements (driver instrumentation), payload bytes |
| Hot reads (customer order detail, manager quote list, printer assignment) | `yarn bench:reads` | p50/p95 over N=50, SQL statements/request, payload bytes |
| Web bundle | `yarn build` + a script reading the Vite manifest | per-route chunk bytes, total JS bytes, CSS bytes |
| Web render (if a browser is available) | documented, not automated here | LCP/INP |

Rules: fixed seed dataset, documented row counts, warm and cold runs reported separately,
p50/p95 over ≥30 samples for reads, single execution for the journey with its statement
count. Every number in a report names its command and environment.

---

## 4. Target budgets

Budgets are per-request, single-node, SQLite, in-process — deliberately strict so that a
real network adds headroom rather than breaking the budget.

| Surface | Budget (p95) | Statement budget | Payload budget |
| --- | --- | --- | --- |
| Public estimator | 60 ms | ≤ 6 | ≤ 4 KB |
| Sign-in | 80 ms (scrypt dominates) | ≤ 8 | ≤ 1 KB |
| Customer dashboard | 80 ms | ≤ 10 | ≤ 12 KB |
| Customer order detail | 80 ms | ≤ 10 | ≤ 16 KB |
| Manager quote list (25 rows) | 100 ms | ≤ 12 | ≤ 40 KB |
| Manager quote builder preview | 80 ms | ≤ 10 | ≤ 8 KB |
| Printer assignment detail | 80 ms | ≤ 8 | ≤ 10 KB |
| Any write command | 120 ms | ≤ 20 | ≤ 4 KB |
| Initial JS (gzipped, per role) | 180 KB | — | — |
| Route chunk (gzipped) | 60 KB | — | — |

The journey target is **≤ 20 statements and ≤ 60 ms** for the same six steps, i.e. the
design goal is an order of magnitude fewer statements, not a speculative latency multiplier.
Whether that becomes a 20× wall-clock win depends on the fixed overhead of the framework,
which is measured rather than promised.

---

## 5. Prioritisation

1. **Statement count on the write journey** (design-level: one aggregate load per step,
   batched inserts). Highest leverage, and it is what the schema decisions already buy.
2. **List projections** — never serialise an aggregate per row; query the projection.
3. **Payload shape** — audience projections are smaller by construction (no internal
   fields), which also reduces privacy risk.
4. **Frontend code splitting per role** so a customer never downloads manager/ops code.
5. **Render cost** — avoid re-render storms from status derivation in components (derive
   once, memoise).
6. Only then micro-optimise individual queries.

---

## 6. Guardrails against performance regressions

- The journey benchmark asserts a **statement ceiling** in CI (a failing test, not a
  dashboard nobody reads). It is set with headroom above the measured value.
- List endpoints have payload-size assertions in tests (a privacy *and* performance check).
- Vite build prints chunk sizes; CI fails if the initial bundle exceeds the budget.
- No cache layer is added to hide a bad query; if a read is slow, the query is fixed.

---

## 7. Honest position on the 20× ambition

20× is plausible **per statement-count** on the journey (289 → ≤ 20 is ~14×, and the
remaining fixed cost is process overhead). It is not claimed as a wall-clock result until
measured on the new stack. The report will state both numbers and the environment, and will
not convert one into the other.
