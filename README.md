# Printy Reimagined

A rebuilt print-brokering product: **a manager owns the customer relationship, a printer owns
production, and Printy owns the truth in the middle.** One price, one person to call, one
state machine.

This repository is an independent implementation written in React + TypeScript. It is not a
port of the original Django/Nuxt system and does not reuse its schema. The investigation that
informed it — with repository-relative citations — is in [`docs/`](docs/).

> **Status: working vertical slice, demo payments.** Every capability below is exercised by a
> passing test or is explicitly marked as not built. Payments run against a local simulator;
> the live M-Pesa adapter is written but fails closed until credentials and a real merchant
> account exist. See [Production readiness](#production-readiness).

---

## What the product does

| Role | What they get | What they must never see |
| --- | --- | --- |
| **Customer** | One price, one named manager, a shareable quote, artwork approval, delivery tracking, a delivery code | Shop identity, production cost, the margin split |
| **Manager** | An inbox of requests, rate-card-based quote building, client ownership, commission, payout status | Another manager's customers or shops' private rates |
| **Printer** | Scoped offers with a payout figure, production actions, approved artwork only, payout ledger | Customer identity, contact details, retail price |
| **Operations** | Verification queue, payment review, payout release, disputes, append-only audit | — (their every action is logged with a reason) |

The non-negotiables are enforced **server-side and in the database**, because hiding a field
in the UI is not authorisation:

- audience projections strip internal fields before serialisation (`packages/domain/src/projection.ts`);
- the quote split must sum to the client total — a SQLite trigger rejects anything else;
- accepted terms are immutable (trigger) and hashed into the order;
- one live assignment per order (partial unique index);
- provider references are unique, and a payment reaches `verified` only through one
  signature-checked, amount-matched path.

## Stack

- **Frontend** — React 19, TypeScript, Vite, React Router. No UI kit; one small design system.
- **API** — Fastify 5 on Node 22, Zod validation, cookie sessions + CSRF, scrypt passwords.
- **Domain** — `packages/domain`: money, pricing, workflow state machines, projections, terms,
  handover codes. Pure TypeScript, no I/O, 44 unit tests.
- **Datastore** — SQLite via `node:sqlite` (`DatabaseSync`), WAL, migrations, triggers. One
  transactional store, no cache, no queue. A durable outbox exists only for email side effects.
- Chosen deliberately over microservices: the workload is one operator, one region, read-light
  writes, and every consistency rule in this product is a transaction.

```
apps/
  api/        Fastify service: routes, services, payments, files, workers, migrations, tests, benches
  web/        React client for customer, manager, printer and operations roles
packages/
  domain/     pure business rules (money, pricing, workflow, projection, handover, terms)
  contracts/  shared Zod schemas and money formatting used by both sides
docs/         01…11: audit, discovery, decisions, architecture, security, performance, validation, errors
scripts/      dev runner, backup, restore
```

## Quickstart

```bash
yarn install
yarn db:reset        # create the schema (refuses under NODE_ENV=production)
yarn seed            # demo users, two printers with rate cards, one open request
yarn dev             # API on :4000, web on :5173 (Vite proxies /api)
```

Open <http://localhost:5173>.

To run everything on one port instead — the built client and `/api` on the same origin, which
is how a single-host deployment serves it — use:

```bash
yarn build
FRAME_ANCESTORS='*' COOKIE_SAMESITE=none SERVE_WEB=1 yarn dev:api   # app at http://localhost:4000
```

`FRAME_ANCESTORS` decides which origins may frame the HTML document (`frame-ancestors`);
it is empty — nobody — by default, so a hosted preview needs it set. `COOKIE_SAMESITE=none`
goes with it: a `Lax` session cookie is not sent inside a cross-site frame, so signing in
would not stick.

**Demo accounts** — password `PrintyDemo2024!`

| Role | Email |
| --- | --- |
| Customer | `customer@printy.test` |
| Manager | `manager@printy.test` |
| Printer (verified, live) | `printer@printy.test` |
| Printer (pending verification) | `printer2@printy.test` |
| Operations | `ops@printy.test` |

Walk the slice: sign in as the customer → **New request** → sign in as the manager → price it →
send the quote → back as the customer → accept → pay (simulator: *Simulate success*) → upload
artwork → manager approves → offers it to the printer → printer produces, dispatches, and gets
a delivery code → customer confirms receipt → operations releases and marks the payout paid.

## Tests and checks

```bash
yarn typecheck                       # 4 workspaces + scripts
yarn test                            # 114 tests: 44 domain, 62 API, 6 web, 2 contracts
yarn build                           # production web bundle
yarn bench:journey                   # full journey: wall clock + SQL statements
yarn bench:reads                     # public quote read: p50/p95 + statements
yarn smoke:ui                        # render every page in jsdom against the running API
yarn catalogue:errors                # regenerate docs/11 from the code
yarn screens:atlas                   # capture every screen as DOM into screenshots/atlas.html
SERVE_WEB=1 yarn dev:api             # single-origin: the built app and /api on one port
```

`SERVE_WEB=1` makes the API serve `apps/web/dist` itself (client-side routes fall back to the
shell, `/api` stays JSON), which is how the app runs on a single port. Run `yarn build` first.

`yarn smoke:ui` needs `yarn dev` running and seeded data, and it walks the demo request
through quote and payment, so re-seed afterwards. Sign-in is rate-limited per account, so
running it repeatedly means starting the API with `PRINTY_AUTH_RATE_LIMIT=off` (ignored in
production). It catches pages that would blank out on real payloads — a render check, not a
layout or browser test.

What the suites prove, in short: the full request→payout journey over HTTP; cross-role and
cross-tenant denial (404 for strangers, 403 for wrong roles); CSRF, session revocation, login
rate limiting; forged and replayed payment callbacks; wrong-amount review; quote versioning
and expiry; stale-revision conflicts; two simultaneous dispatches resolving to one winner;
database invariants (balance, immutability, one live assignment); magic-byte upload rejection.
`yarn smoke:ui` adds the client side: all 19 routes mount and render with live API data.

What they do **not** prove: browser-level end-to-end behaviour (no browser binaries here), the
live M-Pesa path, behaviour under multi-process contention, or malware scanning. Details and
blockers are in [`docs/10_PARITY_AND_VALIDATION.md`](docs/10_PARITY_AND_VALIDATION.md) §5.

## Measured performance

Same workloads, same in-process transport, both warm — legacy Django vs this build.
Full method and per-step profile: [`docs/07_PERFORMANCE_STRATEGY.md`](docs/07_PERFORMANCE_STRATEGY.md).

| Metric | Legacy | This build |
| --- | --- | --- |
| Journey wall clock (request → quote → pay → artwork → dispatch → receipt) | 211.1 ms | **29.0 ms p50** / 31.8 ms p95 |
| SQL statements per journey | 289 | **242** |
| Public quote read p50 / p95 | 7.00 / 8.44 ms | **0.38 / 0.55 ms** |
| Statements per quote read | 9.07 | **2** |
| Initial JS (gzip) | not measured | **104 KB** |

The 20× ambition was met on the hot read path and **not** met on the write journey (7.3×). The
document explains why, retracts the original ≤ 20-statement target, and records what it would
take.

## Production readiness

Local/demo readiness and production readiness are different claims. This build is demo-ready
and **not** production-ready. Gates, all currently open:

| Gate | Why it is open |
| --- | --- |
| G2 PostgreSQL | SQLite is a single-writer local file; a real deployment needs a server database and a connection pool |
| G3 Live M-Pesa | No Daraja credentials or merchant account; the adapter fails closed and never fakes success |
| G4 Payout sign-off | Payouts are recorded liabilities marked paid by a human; no automated disbursement, no "escrow" claim |
| G5 Malware scanning | Uploads are type-checked and stored privately, but not scanned |
| G6 Backup drill | Backup/restore works (drill executed); no schedule, no off-host copy, RPO/RTO unproven |
| G7 Legal wording | Fee structure, refunds and payout terms need review before money is real |
| G9 Monitoring | Structured logs and health endpoints exist; no metrics, tracing or alerts |

Also deliberately not built: OTP client portal for walk-ins, guest estimate persistence, brief
attachments, inventory, refunds automation, public manager directory, multi-shop subcontracting.
Each has its consequence stated in `docs/10` §3.

## Documentation

| Doc | Contents |
| --- | --- |
| [01 Repository audit](docs/01_REPOSITORY_AUDIT.md) | Evidence-first review of `printy_api` / `printy_ui`, labelled observed / test-backed / inference / unresolved |
| [02 Business discovery](docs/02_PRINTY_BUSINESS_DISCOVERY.md) | Reconstructed business model, actors, money flow |
| [03 Feature decisions](docs/03_FEATURE_DECISION_MATRIX.md) | Keep / change / remove / defer, with reasons |
| [04 Architecture analysis](docs/04_CURRENT_ARCHITECTURE_ANALYSIS.md) | What the legacy architecture gets right and wrong |
| [05 Product specification](docs/05_NEW_PRODUCT_SPECIFICATION.md) | Requirements, journeys, edge cases |
| [06 New architecture](docs/06_NEW_ARCHITECTURE.md) | Modular monolith, data model, why not microservices |
| [07 Performance strategy](docs/07_PERFORMANCE_STRATEGY.md) | Method, measured baseline and results, corrected targets |
| [08 Roadmap](docs/08_IMPLEMENTATION_ROADMAP.md) | Slices, gates, status |
| [09 Security threat model](docs/09_SECURITY_THREAT_MODEL.md) | Threats, controls, residual risk |
| [10 Parity and validation](docs/10_PARITY_AND_VALIDATION.md) | Capability trace to tests, what is unverified |
| [11 Error catalogue](docs/11_ERROR_CATALOGUE.md) | Every error code, sorted, with the file that raises it and whether a test pins it |

## Notes on the original system

The source repositories reviewed in `docs/01` were read-only during this work. No code, data,
credentials, payment identifiers or customer records were copied from them, and this project
has no runtime dependency on them.
