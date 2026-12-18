# 09 — Security Threat Model

Defensive document: assets, actors, trust boundaries, controls, privacy, recovery, and
negative tests. No exploitation instructions. Findings from the legacy review are framed as
"what must not be repeated".

---

## 1. Assets

| Asset | Why it matters | Exposure if lost |
| --- | --- | --- |
| Customer identity (name, phone, email, location) | Targeted fraud, harassment, marketing abuse | High |
| Artwork files | Often personal (invitations, IDs, certificates) or commercially confidential | High |
| Commercial terms (shop cost, margin, platform fee) | Disintermediation, margin arbitrage | High if shown to the wrong party |
| Money state (payment verification, payouts) | Direct financial loss | Critical |
| Handover codes | Proof of delivery; a leaked code lets someone else claim receipt | High |
| Session credentials | Full account takeover | Critical |
| Provider secrets (Daraja keys, callback secret, simulator secret) | Forged payment callbacks | Critical |
| Audit trail | Accountability for money and data access | High |
| Availability | A stalled marketplace blocks production | Medium |

---

## 2. Actors and trust levels

| Actor | Trust | Capabilities | Notes |
| --- | --- | --- | --- |
| Anonymous visitor | Untrusted | Estimate prices, view public quote pages by token, track by code | Rate-limited; no enumeration |
| Customer | Authenticated, scoped to own data | Own requests/orders, own payment, own artwork | Cannot see shop or internals |
| Manager | Authenticated + verified | Clients, quotes, shop assignment, artwork approval, dispatch | Cannot see marketplace customer contact pre-payment; cannot move money |
| Printer | Authenticated + verified + live | Own offers/assignments, production stages, dispatch | Sees spec + payout only |
| Ops | Authenticated staff | Everything, audited | Separation of duties still applies (release requires a reason) |
| Provider (M-Pesa) | Semi-trusted | Delivers payment evidence | Authenticated by secret + IP + known reference; evidence is the only path to "paid" |
| Worker process | Trusted internal | Sends email, reconciles, sweeps | Runs with the same DB credentials; no external input |
| Attacker | Untrusted | Network, browser, stolen tokens, malicious files | Assumed to have read this code |

---

## 3. Trust boundaries

```
[ Browser ] --TLS--> [ API edge: session cookie + CSRF + rate limit ]
                          |
                          +--> [ Domain: role + object scope + projection ]
                          |
                          +--> [ DB: constraints + single writer ]
                          |
[ M-Pesa ] --signed/IP--> [ Callback gate ] --> [ Evidence store ] --> [ Verification tx ]
                          |
[ Files ]  <--authorised stream-- [ Storage outside web root ]
```

Every arrow crossing a boundary has a control; the API edge and the callback gate are the
only two places with untrusted input.

---

## 4. Controls (by category)

### 4.1 Authentication and sessions

- Passwords: `scrypt` (N=16384, r=8, p=1, 64-byte key, 16-byte salt), constant-time
  comparison; minimum length 10; no composition rules (length beats complexity theatre).
- Sessions: 256-bit random token, stored **hashed** (SHA-256) in `sessions`; cookie is
  `HttpOnly`, `SameSite=Lax`, `Secure` in production, `Path=/`, 7-day absolute expiry with
  sliding renewal.
- CSRF: double-submit — a `csrf_token` value is bound to the session and must be echoed in
  `X-CSRF-Token` on every unsafe method; compared in constant time. Same-origin only; no
  CORS wildcard in production.
- Sign-out revokes the row. Password change and reset revoke all other sessions.
- Email verification tokens: 32 bytes, hashed at rest, single use, 24h expiry.
- Sign-in failures are rate-limited per IP **and** per account with exponential delay;
  responses never reveal whether an email exists. The limit is on by default; it can be
  switched off only outside production (`PRINTY_AUTH_RATE_LIMIT=off`) because the render
  smoke signs in as four roles per run. Production ignores the switch.

### 4.1a Framing

- JSON, assets and downloads are sent with `X-Frame-Options: DENY`; they are never framed.
- The session cookie is `HttpOnly`, host-only and `SameSite=Lax` unless the deployment sets
  `COOKIE_SAMESITE=none` for an embedded context (which implies `Secure`, since browsers
  reject `None` without it).
- The HTML document is governed by `Content-Security-Policy: frame-ancestors`, which is
  `'none'` unless the deployment lists ancestors in `FRAME_ANCESTORS` (a hosted preview
  needs `*`). The two mechanisms are kept apart deliberately: setting both would let the
  older `X-Frame-Options` win and silently defeat the allow-list.

### 4.2 Authorization

- Two checks on every request: **role** (does this audience apply to the caller) and
  **scope** (does this row belong to the caller). Both server-side, both tested.
- A single projection table decides fields per audience; a route-walking test asserts every
  route handler returns through `present()`.
- Privilege changes (verification, role) are ops-only, audited.
- The active role of a multi-role account is validated server-side against the roles the
  account actually holds (a legacy lesson).

### 4.3 Money

- Integer cents; whole-KES assertion at the payment boundary; DB `CHECK` constraints for the
  split invariant; unique constraints for provider references and payout attempts.
- Payment verification is evidence-based; the browser has no path to it.
- Idempotency keys on all money-adjacent commands.
- Release is manual, reasoned and audited; payout rows are created from immutable accepted
  terms only.
- The simulator cannot run in production (guard on `NODE_ENV` **and** an explicit
  `PAYMENTS_MODE` allowlist).

### 4.4 Files

- Private directory; no static serving; downloads require an authorised relationship to the
  order and stream through the API with `Content-Disposition: attachment`.
- Validation: extension allowlist (`pdf`, `png`, `jpg`, `jpeg`), MIME sniffed from magic
  bytes, 25 MB cap, filename sanitised, stored under a generated ULID key (never the
  user-supplied name), SHA-256 recorded.
- Every upload starts `quarantined` with `scan_status = 'unscanned'`; a `scan` hook exists
  and is **disabled** in this build. Documented production gate G5.
- Artwork versions are immutable; superseded files are not downloadable by printers.
- No file is ever served from the request's own path or with a user-controlled content type.

### 4.5 Input and output

- Every request body/query is parsed by a Zod schema at the boundary; unknown keys are
  stripped; numbers are bounded; strings are length-limited.
- SQL through prepared statements only.
- JSON responses are `application/json`; no HTML interpolation of user data in emails
  (templates escape).
- Error envelopes are `{ error: { code, message, fields? } }` — no stack traces, no SQL, no
  internal identifiers beyond the caller's own.

### 4.6 Abuse and rate limits

| Surface | Limit |
| --- | --- |
| Sign-in | 10/15 min per IP+account, exponential delay |
| Registration / password reset | 5/hour per IP |
| Public quote view by token | 60/min per IP+token (tokens are unguessable, but limit probing) |
| Public tracking by code | 20/min per IP+code, 200/hour per IP |
| Payment initiation | 5/min per customer, 20/hour per order |
| Handover attempts | 5 per order, then locked for ops |
| File upload | 20/hour per user, 25 MB each |
| Everything else | 300/min per session |

Rate limits are in-process (single host) and keyed on the resolved client IP with
`TRUSTED_PROXIES` honoured — the legacy lesson about never trusting a raw
`X-Forwarded-For`.

### 4.7 Audit

`audit_log` records: verification decisions, payment resolution, payout hold/release,
fee policy publication, dispute decisions, ops reads of sensitive records, handover unlocks,
role changes. Each row: actor, action, entity, reason, metadata, timestamp. Append-only;
no update/delete endpoint.

### 4.8 Logging

Structured JSON logs with request id, actor id, route, status, duration. Never logged:
passwords, tokens, session ids, handover codes, full provider payloads, artwork content.
Provider payloads live in `payment_evidence` (access-controlled) because they are needed for
reconciliation.

---

## 5. Privacy boundaries (product-level)

| Data | Customer | Manager | Printer | Ops |
| --- | --- | --- | --- | --- |
| Shop identity | never | own offers | own shop | yes |
| Production cost | never | yes (own orders) | own payout only | yes |
| Shop payout incl. platform uplift / platform fee | never | never | own payout only | yes |
| Margin / platform fee | never | own margin only | never | yes |
| Customer contact | own | origin client; or after payment | never | yes (audited) |
| Artwork | own | own orders | assigned + approved | yes |
| Payment evidence | own receipt | none | none | yes |

Enforcement is field projection (absence, not null), asserted by tests for each audience.

---

## 6. Backup and recovery

**Current build (local/demo):** SQLite file + media directory; `scripts/backup.sh` snapshots
both with a timestamp; `scripts/restore.sh` verifies checksums before replacing. A restore
into a fresh directory is part of the demo verification.

**Production (documented, not executed):**

- `pg_dump` nightly + WAL archiving for point-in-time recovery; media snapshots with the
  same cadence; both encrypted at rest and in transit.
- Retention: 30 daily, 12 monthly. Restore drill monthly, timed and recorded.
- RPO target ≤ 15 min (WAL), RTO ≤ 2 h.
- Artwork retention: keep for the legal/claims window (owner decision), then delete; a
  documented deletion job is required before launch.

---

## 7. Negative test cases (must exist and pass)

**Authentication / session**
1. Request without a session → 401 with the standard envelope.
2. Mutating request without `X-CSRF-Token` → 403 and no state change.
3. Replayed verification token → rejected the second time.
4. Session token from a signed-out session → 401.
5. Sign-in with a wrong password 11 times → throttled, no account enumeration.

**Authorization / scope**
6. Customer requests another customer's order → 404 (not 403, to avoid existence leaks).
7. Manager requests an unassigned request's quote internals → 403.
8. Printer requests an order it is not assigned to → 404.
9. Printer response contains none of: customer name, phone, email, total, margin, fee.
10. Customer response contains none of: shop name/id, production cost, payout, fee.
11. Manager sees only a first name for an unpaid marketplace customer.
12. Ops-only routes reject manager/printer/customer sessions.

**Money**
13. Accept with a superseded version → 409 `quote_superseded`, state unchanged.
14. Accept an expired quote → 409 `quote_expired`.
15. Two concurrent accepts → exactly one order and one payment.
16. Callback with a bad HMAC → 403, no state change.
17. Callback for an unknown reference → 404/ignored, no state change.
18. Duplicate callback → single verified payment, single order.
19. Callback with a different amount → `needs_review`, no order.
20. Browser request claiming success → cannot set `verified`.
21. Release before delivery → 409; with ops override → audited, allowed only with reason.
22. Double release → one payout set (unique constraint).
23. Markup below floor / above cap → 400 with the limit stated; nothing stored.
24. Fee waived for origin client only; marketplace client never waived.

**Workflow / files**
25. Advance with a stale revision → 409, no event written.
26. Advance by a non-assigned printer → 403.
27. Production start without approved artwork → 409.
28. Upload a `.exe` renamed to `.pdf` → rejected by magic-byte check.
29. Download a file without the relationship → 403; non-existent → 404.
30. Handover code wrong 5 times → locked; 6th attempt cannot verify.
31. Complete an order without a dispatch → 409.

**Input**
32. Oversized body → 413; deeply nested JSON → 400; unknown fields stripped.
33. Negative quantity / zero quantity / non-integer cents → 400 with field errors.
34. SQL-injection-shaped strings stored verbatim as data and never executed.

---

## 8. Residual risks (accepted or deferred, stated plainly)

| Risk | Status | Mitigation |
| --- | --- | --- |
| No malware scanning of uploaded artwork | **Open** | Quarantine state + magic-byte checks + documented gate G5 |
| SQLite single writer | **Accepted for now** | Short transactions; PostgreSQL gate G2 |
| No MFA | Deferred | Sessions revocable; password reset single-use; flags in roadmap |
| No IP allowlist on the API | Deferred | Reverse proxy responsibility, documented |
| In-process rate limits | Accepted (single host) | Move to the proxy/Redis when scaling out |
| Handover-code brute force by an insider | Partially mitigated | 5 attempts, 6-char code from an unambiguous alphabet, audit on lock |
| Ops insider misuse | Partially mitigated | Audit log, reason required, separation of duties; no immutable append-only store (database-level) |
| No independent security review | **Open** | This document is a design review, not an audit |
