# 05 — New Product Specification

This is an independent specification derived from the business discovery (`02`) and the
capability decisions (`03`). It is written as requirements that can be tested, not as a
description of screens.

**Vocabulary.** *Customer* (the buyer), *Manager* (owns the relationship; legacy: partner /
broker), *Printer* (the shop that produces), *Ops* (platform administration). A
*Request* is a stated print need. A *Quote* is a priced, versioned offer. An *Order* is
created when a quote is accepted; it becomes *active* (production-eligible) only when
payment is verified. A *Job* is the production work an Order requires. A *Payout* is money owed to a manager or printer.

---

## 1. Product promise (customer-facing, each sentence backed by a rule)

1. "Tell us what you need and get one clear price." → REQ-02, REQ-05.
2. "The price you accept is the price you pay. It cannot change after you accept."
   → REQ-06, REQ-10.
3. "Your payment is protected: we verify it, and we do not release payout until your order
   is delivered and you confirm you received it." → REQ-12, REQ-16, REQ-21.
4. "You will always know where your order is and what happens next." → REQ-14, REQ-19.
5. "The printer never sees your price, and we never share your phone number with
   strangers." → REQ-24.

The word **escrow is not used anywhere in the product**. The enforced behaviour is
described as payment protection (`02` §3.3).

---

## 2. Requirements

IDs are stable; `10_PARITY_AND_VALIDATION.md` traces each to implementation and tests.

### 2.1 Customer requirements

| ID | Requirement | Acceptance criteria |
| --- | --- | --- |
| REQ-01 | A visitor can register with name, email, phone, password and verify their email. | Duplicate email (case-insensitive) is rejected with a field error; unverified accounts cannot create requests; verification link is single-use and expires. |
| REQ-02 | A visitor can get an indicative price without an account for rate-card-defined specs. | Estimate is computed server-side; response contains no shop identity, no internal cost, no margin; a spec outside the rate card returns an explicit "needs a quote" outcome, never a made-up number. |
| REQ-03 | A signed-in customer can submit a request with product, size, quantity, sides, colour, paper, finishing, deadline, delivery location and notes. | Invalid combinations are rejected server-side with field-level messages; the request is persisted in `submitted` state with a human reference. |
| REQ-04 | A customer can choose a manager from those accepting work, or let Printy assign one. | Choosing an unavailable/ineligible manager fails with a clear error; an unassigned request is assigned deterministically by ops rules. |
| REQ-05 | A manager can send the customer a quote; the customer sees price, what it includes, the ready-by estimate and the expiry. | Quote view shows total, line items, speed tier, ready-by estimate labelled as an estimate, expiry timestamp, and version number. |
| REQ-06 | A customer can accept, decline, or ask for a change. | Accept requires a live, latest version and unexpired quote; decline closes the request; "ask for a change" posts a message and marks the quote `change_requested` without changing price. |
| REQ-07 | A customer cannot accept a superseded or expired quote, or one whose price was revised without acknowledgement. | Server rejects with a specific error code (`quote_superseded`, `quote_expired`, `version_mismatch`) and leaves state unchanged. |
| REQ-08 | Two concurrent accepts produce one order. | Second request either returns the same order (idempotent) or fails with `already_accepted`; never two orders, never two payments. |
| REQ-09 | After accepting, the customer sees payment instructions and status that never claims success before verification. | States exposed: `not_started`, `awaiting_confirmation`, `verified`, `failed`, `cancelled`, `needs_review`; a browser callback parameter can never set `verified`. |
| REQ-10 | The accepted price is immutable. | Any later edit creates a new quote version; the accepted order's totals are stored in an immutable `order_terms` record with a hash; no API can mutate them. |
| REQ-11 | A customer can upload artwork after accepting (and before). | PDF/PNG/JPG up to 25 MB; rejected types get a specific message; upload returns a file id and version; artwork is private. |
| REQ-12 | Artwork must be approved before production starts. | A job cannot enter production without an approved artwork version (or an explicit ops waiver that is audited). |
| REQ-13 | The customer can message the manager on a request or order. | One thread per request/order; messages visible to customer, manager and ops only. |
| REQ-14 | The customer sees current stage, what happens next, who acts, and the ready-by estimate. | `GET /orders/:id` returns `stage`, `stage_label`, `next_action {actor, label}`, `eta`, `events[]`; UI renders these without mapping statuses. |
| REQ-15 | The customer is notified of quote sent, payment verified, artwork outcome, stage changes, dispatch and completion. | In-app notification rows + queued email; both carry no shop identity or internal figures. |
| REQ-16 | On delivery, the customer confirms receipt with the code given at dispatch. | Wrong codes are rate-limited and lock after 5 attempts; correct code completes the order; no other actor can complete it. |
| REQ-17 | The customer can cancel before production and sees the consequence. | Cancel before production → order `cancelled`, payment marked `refund_pending_manual`, ops task created; after production starts → cancel is refused with "contact support" path. |
| REQ-18 | The customer sees order history and can reorder. | Reorder creates a new request pre-filled from the old spec and never reuses the old quote. |
| REQ-19 | Every list has loading, empty and error states, and every failure is retryable. | Verified by frontend tests. |

### 2.2 Manager requirements

| ID | Requirement | Acceptance criteria |
| --- | --- | --- |
| REQ-20 | A manager account must be verified by ops before quoting. | Unverified manager can view but not send quotes; server enforcement, test-backed. |
| REQ-21 | A manager can create a request on behalf of a registered customer they own. | Customer sees the request and quote; origin manager recorded; fee-waiver eligibility derived from origin only. |
| REQ-22 | A manager can price a quote from a rate card with a markup, seeing production cost, margin and client total. | Server computes; markup below floor or above cap is refused with the limit stated. |
| REQ-23 | A manager can offer the job to one shop at a time and reassign if declined. | Offer expires; decline requires a reason; history preserved; shop cannot see other offers. |
| REQ-24 | A manager cannot see a marketplace customer's phone, email or full name before payment. | API returns first name only; test asserts absence of `customer_email`, `customer_phone`, `customer_last_name` for unpaid orders. |
| REQ-25 | A manager reviews artwork and proofs and can request changes or approve. | Only the assigned manager can approve; approval records actor + timestamp; rejection requires a note. |
| REQ-26 | A manager can see all their orders, the stage, and what needs their attention. | "Needs my action" list is derived server-side from state. |
| REQ-27 | A manager can see earnings and payout status per order. | Amounts come from the frozen split; no recomputation. |
| REQ-28 | A manager cannot move money. | No manager-reachable endpoint changes payout state. |

### 2.3 Printer requirements

| ID | Requirement | Acceptance criteria |
| --- | --- | --- |
| REQ-30 | A printer account is verified and "live" before receiving offers. | Non-live shop is not offered work. |
| REQ-31 | A printer sees only the assignment: spec, quantity, due date, payout, approved artwork. | Response omits customer identity, retail total, margin, platform fee — test asserts each key absent. |
| REQ-32 | A printer can accept or decline an offer within its validity. | Decline stores reason; expired offer cannot be accepted. |
| REQ-33 | A printer advances production one step at a time with an explicit command. | Each command requires `expected_revision`; stale command returns `409` and changes nothing. |
| REQ-34 | Repeating the same command is safe. | Idempotency key returns the original result; double click does not duplicate events. |
| REQ-35 | A printer can record dispatch with a handover code and delivery note. | Code is generated server-side, shown once, never returned by read APIs. |
| REQ-36 | A printer sees payout owed and work history, never the customer's price. | Test-backed projection. |

### 2.4 Ops requirements

| ID | Requirement | Acceptance criteria |
| --- | --- | --- |
| REQ-40 | Ops can verify manager/printer accounts with a reason. | Recorded in audit log; status transitions are explicit. |
| REQ-41 | Ops can view any order and its full commercial breakdown. | Access recorded in audit log. |
| REQ-42 | Ops can place a payout hold and release payouts. | Release is idempotent, requires payment verified + order delivered/completed, writes payout rows from frozen terms, audited. |
| REQ-43 | Ops can resolve an ambiguous payment (`needs_review`). | The resolution requires a written reason, is audited, and only then creates the order. |
| REQ-44 | Ops can open, acknowledge and resolve a dispute with a decision record. | Decision stored with actor, reason, outcome; no automated refund. |
| REQ-45 | Ops can publish a new fee policy version. | Existing quotes/orders keep their snapshotted policy; new quotes use the new one. |
| REQ-46 | Ops can see operational counters: orders by stage, GMV, fees earned, payout due, needs-review payments, disputes open. | Numbers computed from stored rows, not derived client-side. |

---

## 3. Roles and permissions matrix

`✓` full, `S` self/owned scope, `P` projected subset, `—` none. Server-enforced for every
row (see `09_SECURITY_THREAT_MODEL.md`).

| Resource / action | Customer | Manager | Printer | Ops |
| --- | --- | --- | --- | --- |
| Own profile, sessions | ✓ | ✓ | ✓ | ✓ |
| Other users' contact details | — | P (post-payment or origin client) | — | P (audited) |
| Create request | ✓ | ✓ (on behalf of own client) | — | ✓ |
| View request | S | S (assigned or own client) | — | ✓ |
| Quote: draft/create | — | ✓ | — | — |
| Quote: send | — | ✓ (verified only) | — | — |
| Quote: accept/decline | S | — | — | — |
| Quote: view internal cost/margin | — | ✓ | — | ✓ |
| Quote: view retail total | S | ✓ | — | ✓ |
| Payment: initiate | S | — | — | — |
| Payment: verify | provider only | — | — | resolve ambiguity, audited |
| Order: view | S | S | — | ✓ |
| Order: stage update | — | quality/dispatch only | production stages | ✓ (audited) |
| Assignment: offer/create | — | ✓ | — | ✓ |
| Assignment: accept/decline/update | — | — | S | ✓ |
| Assignment: view payout | — | ✓ | S | ✓ |
| Artwork: upload | S (own order) | S | — | — |
| Artwork: download | S (own) | S (own orders) | S (assigned, approved) | ✓ |
| Artwork: approve | — | ✓ | — | ✓ (audited waiver) |
| Delivery: dispatch + handover code | — | ✓ | ✓ | ✓ |
| Delivery: confirm receipt | S (with code) | — | — | ✓ (audited unlock) |
| Payout: hold / release | — | — | — | ✓ |
| Fee policy: publish | — | — | — | ✓ |
| Audit log: read | — | — | — | ✓ |

### Field-level rules (the privacy boundary)

| Field | Customer sees | Manager sees | Printer sees | Ops sees |
| --- | --- | --- | --- | --- |
| Shop name / id | **never** | own offer/assignment | own shop | ✓ |
| Production cost (what the manager pays the shop) | **never** | ✓ (own orders) | own payout only | ✓ |
| Shop payout including platform-funded uplift | **never** | **never** | own payout only | ✓ |
| Manager margin / platform fee | **never** | own margin (not platform fee) | **never** | ✓ |
| Customer name | own | first name until paid; full after payment if origin | **never** | ✓ |
| Customer phone/email | own | origin client or post-payment only | **never** | ✓ |
| Handover code | at dispatch | can re-display to customer? **no** (printed/parcel only) | shown once at creation | ✓ |
| Provider receipt/reference | own payment | own order payment | **never** | ✓ |
| Internal notes | **never** | own notes | **never** | ✓ |

"Never" means the key is absent from the JSON, not null — and a test asserts absence.

---

## 4. State machines

### 4.1 Request

```
draft ──submit──▶ submitted ──assign──▶ assigned ──quote sent──▶ quoted
  │                   │                    │                       │
  │                   └──cancel──┐         └──cancel──┐            ├─accept─▶ accepted
  └──cancel────────────────────▶ cancelled ◀──────────┘            ├─decline▶ declined
                                                                   └─expire─▶ expired
```
Rules: only `draft` is editable; `submitted`/`assigned` can be cancelled by customer or
ops; a request with an accepted quote cannot be cancelled (use the order).

### 4.2 Quote (versioned)

```
draft ─send─▶ sent ─revise─▶ superseded (new version created)
                ├─accept─▶ accepted        (terminal; creates order + payment intent)
                ├─decline▶ declined        (terminal)
                └─expire─▶ expired         (terminal, by sweep)
```
Rules: only the latest non-terminal version can be accepted; acceptance snapshots terms;
`change_requested` is a *flag* on the live version, not a state.

### 4.3 Payment attempt

```
created ─initiate─▶ initiated ─provider─▶ pending ─evidence ok─▶ verified  (terminal)
   │                    │                    ├─evidence fail────▶ failed
   │                    └─provider reject───▶ failed
   ├─cancel────────────────────────────────▶ cancelled
   └─expire (no attempt in window)──────────▶ expired
pending ─ambiguous evidence─▶ needs_review ─ops resolve─▶ verified | failed
```
Rules: only `verified` creates an order; every transition records the evidence row that
justified it; provider references are unique across the table.

### 4.4 Order / Job

```
awaiting_payment ─(payment verified)─▶ awaiting_artwork ─artwork approved─▶ ready_to_start
   │                                   │
   │                                   └─ops waiver (audited)──▶ ready_to_start
   └─cancel (before payment verified)─▶ cancelled
ready_to_start ─offer accepted─▶ assigned ─printer start─▶ in_production
in_production ─finishing─▶ finishing ─quality ok─▶ quality_check ─▶ ready_for_dispatch
ready_for_dispatch ─dispatch─▶ dispatched ─customer confirms code─▶ delivered ─▶ completed
any state ─dispute─▶ disputed ─ops resolve─▶ (previous state | cancelled)
```
Rules: each transition has one owning role; illegal transitions return `409` with the
current state and the actor who may act; every transition appends an event with actor,
timestamp, from/to, reason and a revision number.

### 4.5 Assignment

```
offered ─accept─▶ accepted ─start─▶ in_progress ─...─▶ completed
   ├─decline─▶ declined
   ├─expire──▶ expired
   └─withdraw▶ withdrawn   (manager reassigns; history kept)
```

### 4.6 Payout

```
due ─release─▶ releasing ─ok─▶ paid
        └──fail──▶ failed ─retry─▶ releasing
due ─hold─▶ held ─release─▶ releasing
```
Rules: `due` is created only by release; amount comes from frozen terms; unique
`(order_id, party, attempt_no)` prevents double payment.

---

## 5. Failure recovery requirements

| Failure | Required behaviour |
| --- | --- |
| Provider callback never arrives | Payment stays `pending`; ops can query; sweep marks `expired` after the window; the customer can start a new attempt for the same order. |
| Callback arrives twice | Second is a no-op returning the stored result; verified amount/receipt unchanged. |
| Callback arrives with wrong amount | `needs_review`; no order; ops sees the delta. |
| Out-of-order callbacks (fail then success) | Terminal-first wins per attempt; a later success for the same provider reference is accepted only if no verified attempt exists for that reference. |
| Two accepts concurrently | One order (idempotent) or `already_accepted`. |
| Printer double-clicks advance | One event; second returns the first result via idempotency key. |
| Stale printer screen | `409` with expected/actual revision; UI refreshes. |
| Email provider down | Outbox retries with backoff; notification row already exists in-app. |
| Artwork upload interrupted | Partial file discarded; no file row created. |
| Job reassigned after shop accepted | Original assignment `withdrawn`, new offer created; shop loses access to future file versions. |
| Handover code lost | Customer gets 5 attempts; after lock only ops can unlock/complete, audited. |
| Payout release fails | Payout row `failed` with reason; retry allowed; no duplicate rows. |
| DB write fails mid-transition | Whole transaction rolls back; event and state are atomic. |

---

## 6. UX requirements (product language, not component names)

1. Every screen answers: *where is this now*, *what happens next*, *who does it*.
2. No internal vocabulary in customer UI: not "assignment", "split", "topology", "escrow",
   "managed job". Use "printer", "your price", "payment protection", "your order".
3. Money always whole KES with a thousands separator (`KES 4,627`), never cents.
4. Dates in Africa/Nairobi with relative wording ("ready by Fri 19 Dec, ~2 days").
5. Errors name the fix ("This quote expired on 12 Dec. Ask your manager for an updated
   price.") and are retryable where retry is safe.
6. Loading uses skeletons for content and spinners for actions; buttons disable while
   submitting; double submission impossible.
7. Empty states explain the next action ("No orders yet. Get a price estimate →").
8. Keyboard reachable; visible focus; 4.5:1 contrast; form errors linked via
   `aria-describedby`; live regions for async results; 44px minimum touch targets.
9. Responsive from 360px; no horizontal scroll on tables (cards on small screens).
10. Role switching, where an account holds several roles, is explicit and server-validated.

---

## 7. Out of scope for this build (explicit)

Live M-Pesa money movement; B2C payouts; refunds; OTP client portal for unregistered
customers; guest drafts; large-format/booklet bespoke calculators; odd-hours/holiday
pricing; inventory counts; multi-currency; VAT invoicing; SMS/WhatsApp delivery; public
manager marketing; file virus scanning; multi-region deployment.

Each appears in `10_PARITY_AND_VALIDATION.md` with an honest status and its business
consequence.
