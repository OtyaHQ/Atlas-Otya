# OtyaPoint provider evidence and receipt foundation

**Status:** schema foundation in review; not a deployed workflow.

## Purpose

Record provider evidence for Otya's own authorised agency operations without treating an SMS, screenshot, statement row or staff report as proof that a payment completed. Keep provider evidence, operator records, provider-confirmed status and accounting receipts distinct.

## Approved evidence sources

The schema accepts evidence categories such as:
- A provider message explicitly shared by an authorised worker.
- A screenshot/file explicitly uploaded by an authorised worker.
- A provider-issued statement/report imported by an authorised owner or operator.

The mobile app must not request general SMS inbox permissions, notification-listener access or provider app credentials for this feature. There is no background reading of personal messages.

## Parsing and human review

The parser accepts supported provider identities (Airtel Money, MTN MoMo and InterSwitch/Quickteller as distinct identities) and extracts only candidates such as transaction reference, amount, transaction kind and wording-claimed status.

The parser's authoritative result is always `providerStatus: UNKNOWN`. A message that says “successful” remains a message claim. It does not become provider-confirmed success and must not automatically post a sale, cash movement, commission or ledger entry.

An eventual review workflow must:
1. Verify the authenticated company membership, branch, work area and duty role.
2. Preserve the source fingerprint and private evidence-file reference.
3. Show parsed candidates beside the original, user-shared evidence where policy permits.
4. Mark uncertain/incomplete/duplicate content for manual review.
5. Reconcile against a trusted provider API or official statement before elevating the evidence level.
6. Record the reviewer, reason, source, reconciliation reference and status history.

## Receipts

An issued receipt snapshots the source record, currency/amount, provider status and evidence level at the moment of issuance. Receipt verification must never expose private employee or customer data. Issued receipts are retained; voiding is an explicit, authorized and audited state transition with a reason.

## Separation from financial execution

These tables do not initiate Airtel, MTN, InterSwitch or Quickteller transactions. They do not call provider payment endpoints, change provider balances, post cash movements or enable bill/airtime execution. Real-money provider actions remain disabled pending contracts, approvals, callback verification, idempotency, reconciliation, recovery and Uganda compliance review.

## Current implementation boundary

Migrations 0005 and 0006 add the database foundation and integrity triggers. The parser is a pure helper with synthetic contract tests. HTTP capture, file upload, human review, statement import, agency receipt issuance UI/API, customer receipt access, retention/void workflows and end-to-end staging acceptance remain to be implemented. The retail cash-sale backend emits its immutable receipt and issuance event in the same database batch as the completed sale, payment allocation, stock movements, journal and idempotency record. The existing receipt number is a reference, not an access credential. The legacy mandatory verification hash is backed by an undisclosed random value that is discarded, and no claim code is issued or returned.


## Account-linked delivery (next integration gate)

- Otya Client must establish an authenticated OID session, verified canonical phone ownership and explicit digital-receipt opt-in. Ordinary receipt delivery needs no SMS or one-time receipt claim code after enrollment.
- At checkout the authorized Atlas cashier may enter the customer's phone at the customer's request. Resolve the exact normalized number privately in OID at issuance, never via a public account-search endpoint. Return an opaque stable OID subject only to the authorized receiving backend. Never trust a subject or verified flag from the cashier browser; never auto-bind a receipt using the phone in a provider SMS or a local customer-directory record.
- Bind the newly issued receipt to that stable subject in an atomic, immutable scope-bound association; a later phone reassignment, new signup or number change must not reassign past receipts. Opt-out disables future automatic delivery. Provide a documented audited dispute/recovery mechanism; do not silently bulk attach historical receipts.
- Unregistered/unverified/ambiguous/ineligible numbers, outages and suspicious requests must remain unassigned. Complete the legitimate sale and offer a private printed receipt; do not silently guess or queue an unverified number for later reassignment. The staff response is generic and must not enumerate accounts or reveal a customer's identity or history.
- Otya Client may list or retrieve only minimal customer-safe receipt fields for the current, live validated OID subject; no staff memberships, costs, provider evidence, payment credentials, contact data or cash-session IDs. Deny cross-subject receipt IDs. Receipt number/phone possession is never authentication. Rate limit lookups by actor and branch, cap burst rates, record redacted outcomes, and use risk-based reauthentication or device confirmation on unusual activity. Push notifications are generic and are sent idempotently from a durable outbox only after commit; no sensitive lock-screen contents.
- Before enabling: implement contract and migration checks in OID and Atlas, app enrollment and opt-out, service-only authorization, revocation/recovery and phone recycling tests, isolation tests for other authenticated users, concurrency/retries/rollback tests, fraud monitoring, and authenticated staging acceptance. No mobile-money execution or historical access is enabled by the retail issuance change.
