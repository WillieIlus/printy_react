# 02 — Printy Business Discovery

**Method.** Reconstructed from code and from the operating notes the repositories contain
(`printy_api/README.md`, `docs/CANONICAL_MODELS.md`, `printy_ui/report.md`,
`printy_ui/results.txt`). Where a statement is a market belief rather than something the
system enforces, it is marked **Hypothesis** and listed in §8 for validation.

---

## 1. The problem, stated plainly

Buying print in Nairobi is a trust problem disguised as a pricing problem.

A customer with 500 business cards, a wedding booklet, or 200 menus does not know:

- what a fair price is (rates are per-sheet, per-side, per-GSM, per-finishing; quotes
  arrive by WhatsApp as a single number with no breakdown);
- whether the shop they were referred to will actually produce what was promised;
- what happens if they pay a deposit and the shop goes quiet;
- when the job will be ready, or what "ready" means.

A print shop, meanwhile, does not want to spend its day quoting strangers and chasing
payment. It has machines, paper stock and a rate card, and it wants paid work with clear
specs.

Between them sits the **print manager** (the code also calls them partner or broker): a
person with customer relationships in a market where relationships *are* the distribution
channel. They know the customer's real deadline, they know which shop can hit it, and they
carry the commercial trust. The legacy product's own vocabulary treats them as first-class:
`UserProfile.origin_manager` (`accounts/models.py`, `accounts/migrations/0003`), quote
assignment (`QuoteRequest.assigned_manager`), and the fee-waiver rule for a manager's own
clients (`pricing/services/fee_waiver.py`).

Printy's thesis is that these three parties plus the platform can transact on rails that
make price, payment and production visible to the buyer **without exposing the shop, the
margin, or either party's commercial terms**. Evidence that this is the intent, not a
retrofit: the entire per-actor projection layer
(`api/visibility.py:39-100`, `*_actor_serializers.py`) and the pre-payment client-identity
rule (`accounts/services/client_visibility.py`).

---

## 2. Actors and incentives

| Actor | Goal | What they bring | What they fear | What the platform gives them |
| --- | --- | --- | --- | --- |
| **Customer** (buyer/client) | A correct print, on time, at a price they can trust | A spec and money | Paying and getting nothing, or a bad print with no recourse | One price, one contact, verified production, payment protection, stage visibility |
| **Manager** (partner/broker) | Earn a margin on deals they already influence | The customer relationship, judgement about which shop can deliver | Being disintermediated, being blamed for a shop's failure, not being paid | Quotes they can build in minutes, a shop network, fee certainty, a payout record |
| **Printer** (shop/production) | Fill capacity profitably | Machines, stock, labour, rate card | Doing work and not being paid; being asked to quote endlessly | Pre-sold, pre-paid work with scoped specs and confirmed payout |
| **Printy ops** | Volume with contained loss | Fee policy, dispute authority, settlement control | Fraud, chargebacks, unrecoverable payouts, disputes nobody adjudicates | Tooling: verification, holds, releases, audit |

The economic logic of the **fee waiver** is the clearest commercial signal in the code:
when a manager brings their *own* client (`origin_manager`), the platform takes no margin
and the manager keeps everything above the shop payout
(`docs/CANONICAL_MODELS.md` "Own-client rule"). Printy monetises **marketplace demand it
creates**, not relationships it did not create. That is a coherent growth model: managers
are incentivised to move their off-platform clients onto Printy for the payment protection
and tracking, while paying nothing for the privilege.

**Inference.** This also means the platform's revenue is concentrated on
newly-acquired customers, which is the most expensive demand to serve. It explains the
public calculator and the "verified managers" marketing surface: they are customer
acquisition, not shop acquisition.

---

## 3. Commercial model as the code actually implements it

### 3.1 What is charged

Every client-facing amount is whole KES (`common/money.py:67`). For a quote built from a
shop production cost `P` and manager markup `M`:

```
client_total  = P + M
shop_payout   = P × tier_shop_floor_multiple      (1.00 / 1.05 / 1.08 by tier)
manager_payout= min(M, M × tier_commission_cap)   (0.60 / 0.45 / 0.35 by tier)
printy_fee    = client_total − shop_payout − manager_payout   ← residual
```

with tiers keyed on `P` (<1000, ≤10000, >10000 KES), a minimum markup of 5% of `P`
(and a tier-specific floor that keeps the fee ≥ 0), and a maximum client price of
3.00×/2.50×/2.00× `P` (`pricing/services/platform_fee_policy.py:190-338`,
`docs/CANONICAL_MODELS.md`).

Three business rules are encoded here and are worth stating in business language:

1. **The customer pays what the manager quoted. Nothing is added at checkout.** The fee is
   inside the quoted total, never a surcharge. This is a deliberate trust choice and it
   shows up in the worked examples.
2. **The shop's payout can exceed its quoted production cost** (the floor multiple) — the
   platform buys reliability for rush/high-value work by paying the shop more, funded from
   the markup. **Inference:** this is a quality/rush lever, not a discount.
3. **The manager's commission is capped as a share of the markup**, so a large markup
   mostly accrues to the platform. This is the actual monetisation curve.

### 3.2 What is not in the code

- **M-Pesa transaction costs.** Who bears the paybill/till charges on collection and on
  B2C payout is nowhere in the code. Unresolved.
- **Tax.** No VAT, withholding or KRA logic exists (grep for `vat` finds only
  `services/tests_vat_visibility.py`; the name suggests a display-only treatment).
  Unresolved and material.
- **Refunds.** `Payment.STATUS_REFUNDED`-style states exist
  (`jobs/choices.py ManagedJobPaymentStatus.REFUNDED`) but no refund service. Refunds are
  a manual operator action. This directly contradicts the marketing promise of a full
  refund on pre-production cancellation (see `01` §7).
- **Payout rails.** `payments/b2c.py` exists; the release path is manual
  (`jobs/payout_services.py:168`). Whether B2C is used in production is unverified.

### 3.3 Payment protection, honestly described

What the system actually does: the customer pays Printy; Printy records a verified
payment; Printy releases payouts to the manager and shop as a **human-controlled step**
gated on payment being confirmed and the job being ready or completed; an operator can
place a hold (`payout_hold`) and record a failure.

What it does **not** do: hold funds in a regulated escrow account, guarantee delivery, or
release only on delivery confirmation. The code is honest about this; the marketing copy is
not.

**Design consequence for the rebuild:** the customer-facing promise must be "your payment
is protected: Printy holds it until the job is delivered, and releases payout after you
confirm" *only if* the system enforces delivery-confirmed release. Since that is a business
policy decision with legal implications, the rebuild implements a configurable release gate
defaulting to **delivered-or-completed**, records it as a policy row with an audit trail,
and labels it "payment protection", never "escrow".

---

## 4. Essential workflows

### 4.1 Customer need → quote → paid job

1. Customer describes the job (product/spec, quantity, sides, paper, finishing, deadline,
   delivery point) and optionally uploads artwork.
2. Customer either picks a manager or accepts Printy's assignment.
3. Manager sources production (shop capability + rate card), sets markup, gets a live
   client total, sends a **versioned** quote with a stated expiry and an estimate for ready
   time.
4. Customer accepts. Price and terms freeze. Customer pays by M-Pesa STK push.
5. Payment verified by provider evidence; job is created; shop is assigned.
6. Artwork is supplied and approved (or a "manager holds artwork" claim is accepted).
7. Shop accepts, produces, updates stages.
8. Manager approves quality, coordinates dispatch.
9. Customer receives with a handover code; job completes; payouts become releasable; ops
   releases.

### 4.2 Failure paths that must exist (evidence)

| Failure | Legacy handling | Evidence |
| --- | --- | --- |
| Quote expires | expiry sweep, 48h default | `quotes/guardrails.py:22`, `expire_quotes` command |
| Manager changes a sent quote | new immutable version + buyer "price updated" acknowledgement before payment | `QuoteVersion.Immutable` fields, `quotes/acceptance.py:68` |
| Sibling quote accepted | other quotes superseded | `quotes/acceptance.py:104-106` |
| STK push times out | stale request expiry, retry | `payments/services.py:365` |
| Amount mismatch / missing receipt | `needs_review`, never "paid" | `payments/services.py:787` |
| Forged callback | secret + IP allowlist, fail closed | `payments/callback_security.py` |
| Artwork missing | production blocked | `jobs/artwork_workflow.py:artwork_satisfied` |
| Shop can't take the job | reassignment with history | `JobAssignment.reassigned_from` |
| Printer stalls | stage timers, ops visibility | `jobs/timing.py`, `analytics` |
| Buyer never confirms receipt | handover code + 5 attempt lock + ops | `jobs/handover.py:27` |
| Payout fails | recorded, retryable | `ManagedJobPayout.STATUS_FAILED`, `record_payout_failure` |

This list is the strongest part of the legacy product: somebody learned these lessons in
production. The rebuild must preserve all of them.

---

## 5. Why quote transparency matters (and what it must not leak)

The buyer must see: a total they will actually pay, what it includes, when it expires, and
what happens on acceptance. The buyer must **not** see: which shop is producing, the shop's
cost, the manager's margin, the platform fee, or internal identifiers. Evidence:
`api/visibility.py:39 SHOP_IDENTITY_KEYS`, `:58 INTERNAL_FINANCIAL_KEYS`, and the client
serializer tests in `api/test_visibility_step5.py`.

The manager must see the shop and the cost (they are buying production) but not the
customer's phone/email/full name until the customer has paid, unless the manager originated
that customer (`accounts/services/client_visibility.py`). The printer must see the spec,
artwork and their payout, and must not see the customer, the retail price, or the margin.

That three-way boundary is the product's actual moat. It is also the thing most likely to
be broken by a well-meaning UI change, which is why the rebuild makes it a **single tested
projection policy** rather than a per-serializer convention.

---

## 6. What should remain human-led

- **Sourcing judgement.** Which shop, at what risk, for this deadline: a manager decision,
  assisted by capability data, never auto-awarded.
- **Artwork adequacy.** A human must approve print-readiness; the platform can check
  format/size/resolution presence but cannot certify a design.
- **Disputes and refunds.** Money movement decisions require an accountable operator with
  an audit trail.
- **Payout release.** Keep it explicit and human while volumes are low and the regulatory
  picture is unclear. Automating release without resolving the escrow question would be
  reckless.
- **Onboarding/verification** of shops and managers.

What should be automated: price computation, quote versioning, expiry, payment
verification, reminders, stage transitions by the party who owns them, handover-code
validation, payout calculation and idempotent record-keeping.

---

## 7. Platform economics — hypotheses to validate

| # | Hypotheses | Why it matters | How to test |
| --- | --- | --- | --- |
| H1 | Managers will accept a commission cap of 35–60% of their own markup in exchange for demand + payment protection | It is the entire revenue model | Interview 5 active managers; A/B a lower cap on new customers |
| H2 | Customers will pay the full amount up front if the platform visibly protects it | Cash-flow model depends on prepayment | Measure drop-off at payment vs pay-on-delivery offers |
| H3 | The tier multipliers (1.00/1.05/1.08) reflect real rush/capacity costs | Over/under-paying shops erodes supply | Compare realised shop margins and on-time rates by tier |
| H4 | A 48h quote expiry is the right pressure | Too short loses jobs; too long loses price integrity | Measure acceptance time distribution |
| H5 | Managers prefer managing their own clients (fee waiver) over marketplace clients | Determines CAC | Cohort revenue per client origin |
| H6 | Customers care about stage tracking as much as price | Justifies the tracking surface and its cost | Instrument track-view frequency and repeat purchase |
| H7 | Print shops will accept platform-mediated work at the floor multiples | Supply is the constraint | Churn/acceptance rate per shop |

None of these are settled by code. They are stated so the rebuild does not silently assume
them.

---

## 8. Open questions (blocking policy, not blocking build)

1. **Legal character of held funds.** Escrow requires a licensed arrangement in Kenya. Until
   confirmed, the product says "payment protection", keeps release human, and moves no real
   money in this build.
2. **Manager status.** Employee vs independent contractor changes tax, payout semantics and
   the meaning of "commission cap".
3. **Refund policy.** The current legal copy promises a full refund before production; no
   code implements it. Either implement (refund record + operator workflow + provider
   reversal) or change the promise.
4. **VAT / tax invoicing.** No invoice document, no tax fields, no receipt beyond the M-Pesa
   code.
5. **Data retention and deletion.** No retention policy, no deletion workflow; artwork can
   contain personal data (e.g. ID layouts, wedding invitations).
6. **Who bears M-Pesa fees and failed-transaction costs.**
7. **Dispute adjudication authority and timelines.** No SLA or decision record exists.
8. **Bilingual requirement.** The API claims English + Kiswahili; the route/model layer has
   no translation state, and only UI strings are localised (`locales/`, `plugins/i18n.ts`).
   Customer-facing notification language is therefore partly aspirational.

---

## 9. Product principles derived from the evidence

1. **One price, frozen at acceptance, never surcharged afterwards.** (Encoded today; keep.)
2. **A quote is a versioned artefact; the accepted version is the contract.** (Encoded;
   make it explicit and hashed.)
3. **Money is integer whole shillings once it becomes client-facing.** (Encoded; keep, and
   strengthen with DB constraints.)
4. **Never show "Paid" without provider evidence.** (Encoded in `payments/states.py`;
   preserve as a product rule, not a UI convention.)
5. **Three audiences, three projections, one policy.** (Encoded diffusely; consolidate.)
6. **The human who owns the relationship owns the price conversation.** The platform
   supplies arithmetic and guardrails, not pricing decisions.
7. **Never promise what the system does not enforce.** Every customer-facing sentence in
   the rebuild must point at a rule in code or be removed. The legacy copy failed this test
   in at least three places.
