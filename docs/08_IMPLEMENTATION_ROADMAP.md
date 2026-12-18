# 08 — Implementation Roadmap

Slices are vertical: each one ends with a working, tested path a person can use. Order is
driven by risk (money and privacy first), not by convenience.

---

## 1. Slices

### S0 — Foundation (no user-visible feature)

Workspace, contracts, domain money math, SQLite connection + migration runner, error
envelope, request logging, health endpoints, CI skeleton.

**Done when:** `yarn test` runs the money/domain unit suite; `yarn db:migrate` creates a
schema from a clean file; `/api/health` responds.

### S1 — Identity and access

Registration, email verification (token in the outbox), sign-in, sign-out, sessions, CSRF,
password reset, role guards, three audience-scoped "me" endpoints.

**Done when:** auth tests pass; a customer cannot call a manager route; a stale CSRF token
is rejected; verification tokens are single-use.

### S2 — Request → quote → accept (the commercial core, no money yet)

Customer submits a request; manager prices it from a printer rate card with markup
guardrails; quote is versioned and sent; customer views it on a tokenised public page,
asks for a change, accepts, or lets it expire. Immutable accepted terms + hash.

**Done when:** E2E test walks request → quote v1 → revision v2 → stale accept rejected →
accept v2 → order + terms created; two concurrent accepts yield one order; the customer
payload contains no shop identity or internal figures (key-absence test).

### S3 — Payment verification

Payment intent on acceptance; simulator provider with HMAC-signed callbacks; verification
rules; duplicate/out-of-order/wrong-amount handling; reconciliation sweep; ops
`needs_review` resolution. Production fails closed.

**Done when:** verified callback creates the order exactly once; duplicate callback is a
no-op; wrong amount → `needs_review` and no order; browser cannot influence verification;
simulator refuses to run with `NODE_ENV=production`.

### S4 — Artwork and production

Artwork upload (private, sniffed, versioned), manager review/approval, printer offer
accept/decline, staged advance with revisions and idempotency, dispatch with handover code.

**Done when:** production cannot start without approved artwork; stale advance returns 409
and changes nothing; printer payload omits customer identity and retail price; approval
records actor and timestamp; printer can download exactly the approved files.

### S5 — Delivery, completion, payout release

Customer confirms receipt with the code; payout eligibility; ops release from frozen terms;
payout failure/retry; audit entries.

**Done when:** release is impossible before delivery (or ops override with reason);
double release creates no duplicate payouts; handover code locks after 5 attempts;
all ops actions appear in the audit log.

### S6 — Role dashboards and the UI

React app: auth, customer request/quote/pay/track, manager desk (inbox, quote builder,
orders, artwork review, dispatch), printer desk (offers, job detail, advance, payout),
ops console (verification, payments, payouts, disputes, counters). Accessibility,
responsive, loading/empty/error states.

**Done when:** the full journey is executable in the browser against the seeded demo;
keyboard-only path works; no screen exposes a forbidden field.

### S7 — Operations, docs, CI, benchmarks

Seed/demo dataset, runbook, threat model, parity matrix, journey/read benchmarks,
bundle-size check, CI green, README quickstart.

**Done when:** a fresh clone can run `yarn install && yarn db:migrate && yarn seed && yarn dev`
and complete the journey, and `yarn ci` passes from scratch.

---

## 2. Dependencies

```
S0 ──▶ S1 ──▶ S2 ──▶ S3 ──▶ S4 ──▶ S5
                 │                │
                 └──────▶ S6 ◀────┘   (S6 can start after S2 for the request/quote UI)
S7 depends on S1–S6
```

Money/domain and projections (S0/S2) are hard dependencies of everything; nothing else can
be parallelised safely without them.

---

## 3. Risks and mitigations

| Risk | Likelihood | Impact | Mitigation |
| --- | --- | --- | --- |
| SQLite write contention under concurrency | Medium | High | `BEGIN IMMEDIATE`, short transactions, revision checks; PostgreSQL gate G2 before launch |
| Payment simulator mistaken for real payments | Medium | Critical | Hard fail-closed in production; banner in UI when simulator active; runbook gate G3 |
| Privacy regression in a new projection | Medium | Critical | One projection table + key-absence tests + route-walking test |
| Scope creep back toward legacy (marketplace + managed) | High | Medium | `03` decisions are explicit; removed capabilities have stated consequences |
| Frontend duplicating server workflow | High (it happened twice already) | Medium | API returns `allowed_actions` and `next_action`; UI has no status→label mapping |
| No live M-Pesa verification possible here | Certain | High | Adapter written and guarded, marked unverified, gate G3 |
| Time-boxed delivery leaves a gap | Medium | Medium | Slices are independently shippable; continuation checklist in the final report |
| Hand-rolled UI without a design system | Medium | Low–Medium | Tokens + primitives + a11y checks; no visual debt carried from legacy |

---

## 4. Rollout gates (production)

| Gate | Requirement | Verified here? |
| --- | --- | --- |
| G1 | All tests green, CI reproducible from a clean clone | Yes (local + CI config) |
| G2 | PostgreSQL migration executed and the full suite re-run against it | **No** — no server available; documented steps required |
| G3 | Live M-Pesa: credentials, callback URL with secret, IP allowlist, a sandbox STK verified end to end, then a production smoke payment | **No** — cannot access Daraja; simulator only |
| G4 | Payout release procedure signed off by ops, with a manual reconciliation drill | **No** — policy owner decision |
| G5 | Malware scanning of uploads enabled, or a documented risk acceptance | **No** — hook present, scanner not provisioned |
| G6 | Backup + restore drill executed (DB + media), retention policy agreed | **No** — procedure documented only |
| G7 | Legal review of "payment protection" wording and refund policy | **No** — owner decision; wording avoids escrow |
| G8 | Accessibility audit (manual + axe) and mobile device pass | Partially — automated checks only |
| G9 | Monitoring/alerting for payment anomalies and worker lag | **No** — metrics endpoints documented |

Each gate is restated in `README.md` ("Production readiness") and in the parity document.

---

## 4b. Status at this commit (measured, not projected)

| Slice | Status | Evidence |
| --- | --- | --- |
| S0 Workspace, tooling, schema, migrations | done | `yarn typecheck`, `yarn db:migrate`, `yarn seed` |
| S1 Auth, sessions, CSRF, rate limits, verification | done | `apps/api/test/auth.test.ts` (7 tests) |
| S2 Request capture + manager pricing + versioned quote | done | `journey.test.ts`, `workflow.test.ts` |
| S3 Accept + terms snapshot + payment verification (simulator) | done (live adapter unverified, gate G3) | `payments.test.ts` (6), `journey.test.ts` |
| S4 Artwork upload/review + private storage | done | `journey.test.ts`, `authz.test.ts` |
| S5 Assignment + production + QA + dispatch + handover receipt | done | `journey.test.ts`, `workflow.test.ts` |
| S6 Payout release + ops console + audit | done | `journey.test.ts`, `payments.test.ts`, `ops.tsx` |
| S7 Hardening: benchmarks, backup/restore drill, docs update | done locally | `docs/07 §6`, `docs/10 §5`, backup drill |
| Web client for all four roles | done (typechecked, built, unit-tested; no browser E2E) | `apps/web/src`, `apps/web/test` |
| PostgreSQL port, live M-Pesa, malware scanning, metrics | **not started** — all gated | §4 gates G2, G3, G5, G9 |

The vertical slice is complete and green. What is *not* done is everything that requires
external accounts or infrastructure; those are named as gates rather than faked.

---

## 5. Completion criteria for this assignment

- Ten documents written, internally consistent, each claim labelled and cited.
- A working vertical slice: request → quote → accept → verified payment → artwork →
  assignment → production → dispatch → delivery → payout release, with role-scoped UI.
- Tests: unit (money, pricing, state machines), API integration per capability,
  authorization/negative tests, concurrency tests, payment simulation tests, frontend
  component tests.
- Benchmarks measured on the new stack with the same method as the legacy baseline.
- Honest reporting of what is implemented, partial, deferred, and unverified.

---

## 6. Continuation checklist (if the run ends early)

1. Finish the slice in progress; leave the repository building and tests green.
2. Update `10_PARITY_AND_VALIDATION.md` with each capability's true status.
3. Record any half-implemented route: it must be absent or return `not_implemented`, never
   silently accept input.
4. Note the next slice, its first test, and any blocked gate.
