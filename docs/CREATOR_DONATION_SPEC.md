# PStudio Creator Donation — Specification and Implementation Gate

Status: amount-validation foundation implemented; payment integration intentionally disabled
Date: 2026-12-05

## 1. Product definition

Creator Donation is an optional, one-time contribution separate from the recurring Creator Support subscription and separate from Pro / Ultra subscriptions.

| Item | Rule |
| --- | --- |
| Currency | JPY |
| Minimum | ¥100 |
| Maximum | ¥10,000 |
| Increment | ¥100 |
| Billing cadence | One time only |
| Eligibility | Free, Pro, and Ultra users; account/guest policy is determined by the eventual checkout design |
| Public name display | Opt-in only; anonymous by default |
| Product entitlement | None |
| Effect on engine features, rendering, quotas, and support priority | None |
| Relationship to Creator Support | Independent; users may choose either or both |

Creator Donation must not be described as a tax-deductible charitable donation unless that classification has been confirmed by qualified review. It is a voluntary contribution to support PStudio development.

## 2. User experience requirements

- Offer selectable presets (for example ¥100, ¥300, ¥500, ¥1,000, ¥3,000, ¥5,000, and ¥10,000) and a custom amount field.
- The custom amount accepts only whole-yen values that are multiples of ¥100, within the inclusive ¥100–¥10,000 range.
- Show the final JPY amount and clearly state that the payment is one-time and does not renew.
- Do not preselect a high amount. A low-value option must be equally accessible.
- Do not use countdowns, pressure copy, guilt-based messaging, repeated prompts, or obstructive cancellation flows.
- Make clear that supporting PStudio is optional and does not unlock engine capabilities.
- Public supporter-name display must be a separate, explicit opt-in and default to anonymous.
- Do not imply that a submitted amount is paid until the payment provider confirms it.

## 3. Server-side contract

The browser is untrusted. The server must independently validate the amount; hiding invalid values in the UI is insufficient.

The initial code foundation is `creator_donation.py`:
- `validate_donation_amount(value)` normalizes an integer or ASCII decimal form value.
- Rejects booleans, floats, decimals, signs, separators, currency symbols, non-ASCII digits, nulls, containers, out-of-range amounts, and values not divisible by 100.
- `create_donation_order(value)` returns immutable one-time terms with JPY currency and no entitlement grant.
- The module does not create checkout sessions, access payment credentials, persist contributions, or represent a completed payment.

The authoritative amount, currency, one-time cadence, and product classification must be constructed server-side. Never accept a client-supplied price ID, currency, recurring interval, entitlement, or "paid" status as authoritative.

## 4. Required payment lifecycle before activation

1. Create a durable pending contribution record with an internal ID and validated amount.
2. Create a provider-hosted one-time checkout session on the server using an idempotency key derived from that contribution ID.
3. Keep payment credentials on the provider's hosted page; PStudio must not store card numbers or security codes.
4. Verify provider webhook signatures and deduplicate immutable event IDs.
5. Transition the contribution record idempotently from pending to paid, failed, expired, or refunded using verified provider events. The return URL alone must never mark a contribution as paid.
6. Reconcile provider state and local records, and provide a safe refund/support process.
7. Store only the minimum transaction metadata needed for accounting, customer support, and legal obligations; define access controls and retention.
8. Rate-limit checkout creation and protect the endpoint against CSRF, spam, replay, and duplicate submissions.

## 5. Required tests before payment activation

- Amount boundary and increment tests (¥100 and ¥10,000 accepted; ¥99, ¥10,001, ¥101, and ¥9,999 rejected).
- Reject floats, booleans, signed values, comma/currency-formatted values, non-ASCII digits, and oversized input.
- Duplicate checkout requests with the same idempotency key create no duplicate payable sessions.
- Invalid or forged webhooks cannot change contribution state.
- Duplicate and out-of-order webhook delivery cannot duplicate a contribution or corrupt its state.
- Browser redirect to a success URL without a verified webhook does not mark payment complete.
- Failed, expired, canceled, and refunded payments are represented correctly.
- Contribution records are never interpreted as subscription entitlements.
- Free engine functionality and all existing project data remain unchanged.

## 6. Activation blockers

Payment must remain unavailable until all of the following have passed review:

- A durable database schema and migrations for contribution records.
- A selected payment provider and server-side checkout integration.
- Verified webhook signatures, event idempotency, reconciliation, and refund handling.
- Rate limiting, CSRF protection, abuse controls, monitoring, and operational support.
- Clear checkout disclosures, privacy/retention rules, refund policy, and Japanese legal/tax review.
- Payment-provider account age/contract requirements and guardian consent requirements where applicable.
- Staging tests with provider test credentials and a production kill switch.

No live payment is enabled by this specification or by the amount-validation module alone. Do not publish Creator Donation as available until the activation blockers are closed.
