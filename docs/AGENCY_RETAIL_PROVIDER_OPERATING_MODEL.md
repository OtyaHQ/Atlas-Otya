# Agency, retail and provider operating model

**Current decision — 28 December 2026:** Atlas may collect payments only for Otya's own goods using a separately verified merchant collection integration. Staff execute mobile-money agency, bill, airtime and data services on authorized external agent SIMs, phones or provider portals. Atlas records and reconciles those external operations; do not build or enable direct agency/bill execution adapters. The detailed older provider-API proposals below are historical and superseded wherever they imply direct agency execution. Preserve account and ledger separation, authorization, audit and reconciliation. This is not production activation.

## 1. Non-negotiable product boundaries

Opoint may manage several business lines for one company, but it must not blend their funds, provider relationships, tills, permissions or reporting.

| Business activity | What it does | Primary balance / record |
|---|---|---|
| Retail POS | Sell goods and services; track stock, tax, discounts, returns and refunds | Retail cash drawer, sale tender, stock and sales ledger |
| Mobile-money agency | Customer cash-in and cash-out under an authorised operator/agent agreement | Physical agent cash drawer and provider-specific agent e-money float |
| Merchant collections | Receive payment for the company's own retail invoice/sale | Provider-issued merchant till/collection account and settlement receivable |
| Bill payments / airtime / data | Sell or facilitate a distinct provider/biller service | Provider/biller-specific payment intent, payable/receivable and commission |
| Settlement | Move cleared merchant funds to the nominated bank account | Provider settlement batch and bank statement |
| Corporate finance | Fund, rebalance, withdraw or transfer company liquidity | Explicit treasury transfer between named accounts |

These are different economic activities. A retail sale paid by mobile money is not a mobile-money agency cash-in. A merchant collection till is not an agent float wallet. A provider settlement is not an agency cash-out. The API, database relationships, ledger accounts, operator permissions and reports must preserve those differences.

Opoint's D1 database is the authoritative business and accounting record. Otya ID authenticates the person; Opoint resolves company membership, branch scope, work area, provider relationship and permission on the server. Omy Play has no access to Opoint financial records or provider credentials.

## 2. Account, outlet and till model

Treat the following as separate first-class records; do not use one generic "till balance":

1. **Retail till / POS terminal** — Opoint terminal identity, assigned branch, cashier, cash drawer and shift. It may include barcode scanner, receipt printer, cash drawer, customer display and card terminal identifiers.
2. **Retail cash drawer** — physical currency held at one branch/terminal. Every drawer has a cash session, opening cash, expected cash, counted close, variance and handover.
3. **Mobile-money agent outlet account** — a provider-authorised agent account or wallet used for cash-in/cash-out. It has its own provider, provider agent/outlet identifier, SIM/line relationship where applicable, float ledger account and provider balance observations.
4. **Merchant collection account / merchant till** — provider-issued merchant number, merchant code, shortcode, paybill, QR or other collection identifier for customers paying for the company's goods/services. This is not the agent float account, even where the same network offers both products.
5. **Biller / service-provider account** — a separate product and credential relationship for airtime, data, utilities, government payments or other billers.
6. **Bank settlement account** — the pre-approved bank account to which a provider settles merchant collections. Store only a masked account reference and provider confirmation; do not assume settlement is immediate.
7. **Provider technical integration** — API application/client, environment, callback endpoint, credentials reference, certificates/IP allow-list and permitted operations. This is not a till and must never be stored as a till number.

Every provider account/till mapping must be scoped to company, legal entity, country, currency, provider relationship, branch/outlet, business purpose, effective dates and status. A provider identifier is unique within the provider's own namespace; retain it as a reference, not as Opoint's primary key. Keep the raw provider-issued identifier encrypted or access-restricted where it is sensitive, and display only a masked form to staff without the required permission.

**Default rule:** use separate provider account/till IDs for agency and merchant activity. Where a provider contract explicitly requires a shared identifier, keep distinct Opoint purpose records and ledger dimensions and obtain written provider confirmation. Never silently route retail collections into an agency float balance.

A company may have both an agency counter and a retail shop at one physical address. The company and branch can be shared, but cash drawers, provider accounts, operator assignments, stock, tills, fees, commissions and reconciliation remain purpose-specific. Where the provider requires separate lines/accounts per location, create a mapping for each approved outlet. Never invent merchant codes or agent numbers.

## 3. Accounting and money separation

All money values remain integer minor units for the configured currency. Uganda's current Opoint production model uses whole-shilling UGX amounts; any later country/currency must introduce currency-specific precision and limits rather than silently changing the UGX rule.

Maintain separate ledger accounts and account dimensions for at least:

- Retail cash on hand, by branch and drawer.
- Mobile-money agent float, separately for MTN, Airtel and each provider outlet/account.
- Merchant collection funds awaiting provider settlement, separately by provider and merchant till.
- Bank settlement balances, by bank account and currency.
- Provider fees, agent commissions earned, commission receivables, biller payables and service revenue.
- Inventory, cost of goods sold, tax payable, refunds payable and cash over/short.

Illustrative agency postings, subject to the company's approved chart of accounts and the provider's exact transaction semantics:

- **Cash-in:** customer gives physical cash and receives e-money from the agent. Debit the agent cash drawer; credit that provider's agent float. Recognise the provider commission only under the contracted commission rules and after it is supported by provider evidence.
- **Cash-out:** the agent receives e-money from the customer and gives the customer physical cash. Debit the provider's agent float; credit the agent cash drawer. Cash must not be handed out until the provider transaction is independently confirmed as successful.
- **Float top-up / rebalance:** record the source and destination accounts as a separate treasury transfer with a bank/provider reference and approval. Do not disguise a float purchase as customer cash-in.
- **Merchant collection for a retail sale:** debit provider collection receivable (or the approved provider clearing account); credit the sale tender/receivable. On actual settlement, debit the bank account and credit the provider clearing account, net of separately identified fees.
- **Retail cash sale:** debit the assigned retail cash drawer; credit sales revenue/tax accounts, and separately debit cost of goods sold and credit inventory where stock is tracked.
- **Refund/reversal:** create a linked compensating transaction and new journal entry. Never edit or delete a posted sale, payment, provider operation or journal entry.

Do not double-count a transaction's principal, fee or commission. Provider gross amount, customer charge, provider fee, agent commission, tax and net settlement must be separate fields and separate accounting effects. A provider's statement and contract, not a guessed percentage, determine the actual commission and settlement calculation.

## 4. Workforce, segregation of duties and tills

Opoint's company membership and work-area assignment model is the security boundary. Roles are resolved from the server and constrained by company, branch, work area, provider relationship, outlet account and shift. A UI-selected role, employee ID, branch or provider account is never trusted without server validation.

Recommended permission groups:

| Work area | Typical role | Permitted actions |
|---|---|---|
| Retail | Cashier | Open assigned drawer, sell approved products, issue receipt, request permitted cash tender |
| Retail | Stock controller | Receive and transfer stock, perform counted adjustments with reason and approval |
| Retail | Retail supervisor | Approve discounts/voids within limit, approve cash variance, close/reopen via controlled process |
| Agency | Agent operator / teller | Run only assigned provider operations, outlet account and limits; record customer service |
| Agency | Agency supervisor | Approve restricted operations, cash/float variances, reversals and operator handover |
| Finance | Reconciliation officer | Import statements, match transactions, investigate variances; cannot create customer payments |
| Finance | Finance approver | Approve settlement, write-off, high-value adjustment or refund within assigned limits |
| Company | Owner / admin | Manage legal entity, branches, provider agreements, roles and limits; sensitive money actions still require step-up and audit |
| Assurance | Auditor / read-only | View authorised statements, audit trail and reports; no transaction writes |

Enforce maker-checker for high-risk actions: float top-ups, cash/float adjustments, large transactions, refunds, reversals, till reassignment, commission changes, bank settlement instruction changes, manual success confirmation and reopening a closed shift. The person who initiates an action must not approve the same action. Require reason codes and evidence. A break-glass owner override must be time-limited, step-up authenticated, alerted and immutable in the audit trail.

Provider operators must have current company/branch assignment, provider account grant, training/approval state, valid work assignment and any required company-registered SIM/line/device assignment. Revocation, suspension, expired training, a returned SIM or expired provider agreement must immediately stop new writes and revoke active grants. Never request, store, transmit or log a customer's wallet PIN or OTP.

## 5. Transaction lifecycle and error handling

Use an explicit state machine for every external financial operation:

CREATED -> VALIDATING -> PENDING_PROVIDER -> SUCCEEDED | FAILED | UNKNOWN | EXPIRED | MANUAL_REVIEW

A confirmed later reversal is a separate REVERSED outcome linked to the original transaction; the original event and journal remain immutable. The exact allowed transitions must be provider-specific and tested.

Before sending a request:

- Authenticate through Otya ID and authorise active Opoint company, branch, work-area, operator, till and provider scope.
- Validate the customer/account reference, transaction type, permitted currency, provider/agent limits, outlet status, staff limits, operating hours and available cash/float.
- Show principal, customer fee, commission treatment, provider and destination before final confirmation.
- Require a unique idempotency key and persist the intent plus an outbox event atomically.
- Reserve the relevant local capacity where needed; never let concurrent requests spend the same recorded float or drawer balance.

After sending:

- Treat HTTP 202 Accepted, a request ID, a customer PIN prompt, or an API acknowledgement as **pending**, not paid.
- Verify callbacks with the provider's documented signature/authentication method, timestamp/window and event identity. Correlate the callback to a known intent and verify provider reference, amount, currency, account/till, operation type and final status.
- Deduplicate callbacks and provider events. A repeated event must not post a second journal entry, cash movement, sale or receipt.
- Use the provider's status enquiry before retrying an uncertain initiation. A timeout, disconnected phone, gateway error or lost callback is UNKNOWN, not FAILED.
- Retry only a safe status query or a provider-documented idempotent request using the same key/reference. Never create a new payment merely because the first HTTP request timed out.
- A provider message/SMS or screenshot may be retained as untrusted evidence for review; it cannot by itself make a transaction successful.
- Do not allow cash-out, goods release, receipt finalisation or settlement completion on an unknown result.

Error classes and operator presentation:

| Class | Examples | System action |
|---|---|---|
| Validation / policy | Bad number, wrong till, inactive operator, limit exceeded, expired contract | Reject before provider call; explain field/policy; no financial posting |
| Customer/provider decline | Insufficient wallet, blocked account, customer declined, invalid recipient | Mark failed only from trusted final provider result; explain safe next action |
| Insufficient agency liquidity | Low provider float or insufficient physical cash | Block before request; show which resource is low; prompt approved top-up/rebalancing |
| Throttle / temporary outage | 429, 5xx, connection refused, provider maintenance | Back off for status checks; trip provider circuit breaker; preserve pending work |
| Ambiguous timeout | Request may have reached provider but no result received | Mark unknown; freeze duplicate initiation; enqueue status inquiry and reconciliation |
| Callback failure | Invalid signature, replay, unknown transaction, amount mismatch | Quarantine event; do not post; alert operations/security; retain redacted evidence |
| Ledger/integrity conflict | Duplicate source, unbalanced journal, negative float/cash, stock mismatch | Reject atomic batch; do not partially post; raise high-priority incident |
| Reconciliation variance | Missing, duplicate, late or mismatched provider/bank line | Open a case; keep unmatched amount in suspense; require evidence and approval |
| Compliance/provider suspension | KYC expired, merchant/agent agreement suspended, credential revoked | Disable the provider/account immediately; prevent new requests; preserve lookup/export access |

Use bounded exponential retry with jitter for safe background work, a dead-letter queue for exhausted events, queue age and backlog alerts, provider health/circuit-breaker controls, and a manual-review queue. Every error response must have a stable machine-readable code, request/correlation ID, safe customer-facing text and an internal diagnostic category. Logs must redact phone numbers, credentials, secrets, wallet references and raw customer payloads. No stack traces or provider secrets go to mobile clients.

## 6. Daily cash, float and settlement controls

A cash session belongs to one physical cash drawer, one branch and one operator/authorised handover. Record opening float, cash sales, agency cash-ins, agency cash-outs, approved expenses, cash drops, cash refunds and expected close separately by source. Count by denomination where operationally useful. A close records expected amount, counted amount, difference, explanation, evidence, operator and approver. A closed session is immutable except for a controlled correction record.

Provider float is separate from physical cash and is tracked per provider outlet account. Keep last observed provider balance, observation source, time, age, pending reservations, minimum/maximum thresholds and reconciliation state. A stale balance is not a live provider balance; enforce conservative transaction limits or block risk-increasing operations until refreshed.

Daily or provider-agreed reconciliation must match:

1. Opoint agency operations to provider transaction statements and current provider balance.
2. Opoint merchant collection intents to the provider collection statement and merchant till.
3. Provider settlement batches to the nominated bank statement, including fees, netting, partials and reversals.
4. Retail POS tenders to cash drawer/card/provider statements and the sales ledger.
5. Commission earned to the provider's actual commission statement or contractually verified evidence.
6. Opening float, top-ups, cash drops, close counts and approved transfers.

Support automatic matching by provider reference, amount, currency, account, timestamp window and transaction type, then supervised manual matching. Unmatched items need age buckets, owner, reason, evidence, next action and resolution approval. Never force-close a mismatch by changing the original amount or marking an unresolved provider request as successful.

## 7. Retail POS controls

Retail and agency counters may share a branch but not a drawer or cash session by default. Retail POS should support product/SKU/barcode, category, unit of measure, tax treatment, stock location, cost/selling price, discounts, promotions, supplier/purchase orders, goods received, transfers, stock counts, wastage, returns, receipts and audit history.

A sale records immutable item/price/tax snapshots and one or more tenders. Each tender is its own payment record with amount, currency, channel, provider/terminal reference, status and allocation. Support split tender only when every component is independently confirmed and the allocated amounts equal the sale total. A pending mobile-money tender does not complete the sale or permit goods release unless a documented credit policy explicitly allows it.

Returns must point to original sale lines and quantities. Refunds cannot exceed the paid and refundable balance, must follow the original payment channel unless the provider/policy allows another route, and require separate permission/approval above configured thresholds. Discounts, voids, price overrides, stock adjustments and negative-stock exceptions are permission- and reason-controlled. Inventory and journal postings are atomic.

Offline mode is limited to clearly marked, encrypted retail drafts or a tightly bounded cash-only queue with device identity, local sequence and idempotency. The client must show that the record is not synced/final where appropriate. Do not allow offline mobile-money agency operations, offline provider-payment success, offline float changes or duplicate final receipts. Sync conflicts go to review; never overwrite server stock or financial state.

## 8. Provider onboarding and requirements register

There is no universal mobile-money API. Each provider, product, country, legal entity and environment has its own contract, account/till identifiers, credentials, limits, settlement rules, callbacks, certification and support path. Create a provider onboarding case with owner, documents, requested services, approval evidence, effective dates, limits, test results and renewal dates.

### MTN MoMo Uganda

Before production, obtain the specific MTN-approved participation route (agent, merchant, corporate, integrator/processor or aggregator), executed agreements and service scope. MTN's Uganda payment-system rules state that integrators/PSPs/aggregators submit KYC for contracting; indirect integrations may require a formal letter signed under the client's signature mandate naming the aggregator; participants use valid integration credentials, approved service roles and transaction/account-holding limits, and comply with security/connectivity and AML requirements. Retain the MTN support and reconciliation escalation matrix.

For API integration, provision the correct product subscriptions (for example, Collections and/or Disbursements), create the API user/key, obtain access tokens, configure the provider-approved callback and use status enquiry to resolve requests. A request accepted with HTTP 202 and a customer PIN prompt is not final success. Separately document agent SIM/wallet and merchant settlement arrangements; the MTN rules describe authorised-personnel self-liquidation from the client's own merchant wallet to a predefined bank account, so do not apply merchant settlement assumptions to an agent float account.

Official references:
- https://www.mtn.co.ug/mtn-mobile-money-payment-system-rules/
- https://momoapi.mtn.com/content/html_widgets/alv5e.html

### Airtel Money Uganda

Separate Airtel's agent relationship from Airtel Money Pay merchant acceptance and from Airtel Africa API access. For a formal merchant, Airtel's published Uganda merchant FAQ lists company registration/incorporation evidence, constitutional or partnership documents, director particulars, LC letter/Form 18, trading licence, director IDs/passports and TIN certificate. It states merchant number/code assignment and notes a UCC approval condition for more than 100 lines. Airtel's micro-merchant product has a different, lighter onboarding route; it must not be mistaken for approval to operate an agency or a corporate API integration.

For API access, register the business/application in the Airtel Africa Developer Portal, select the country and products, complete legal/compliance onboarding and production approval, and retain country-specific credentials, permitted APIs, callback/security configuration and settlement instructions. Confirm the current Uganda production requirements directly with Airtel before provisioning or enabling any operation; public portal capabilities do not guarantee that a given Opoint company has been approved.

Official references:
- https://developers.airtel.africa/developer
- https://cdn-webportal.airtelstream.net/website/uganda/assets/pdf/Airtel-Money-Pay-Merchant-FAQs-2026.pdf
- https://cdn-webportal.airtelstream.net/website/uganda/assets/pdf/FAQs-Mircro-Merchants-2026.pdf

### Quickteller Business and InterSwitch Marketplace Routing

Treat these as separate products, account records, agreements, credentials, API contracts and certification tracks. Do not reuse a Quickteller Business Pay Item ID or client secret as an InterSwitch Marketplace Routing credential.

For Quickteller Business, its documentation describes onboarding a business account in test mode first, followed by further contact, KYC and settlement details before live payments. Its Developer Tools credentials include Merchant Code, Pay Item ID (Payable Code), Client ID and Secret Key. These are secret/controlled configuration and are never returned to the mobile app or logged. Confirm Uganda support, settlement bank requirements, supported tender types, refund/reversal support, fees and production certification with Interswitch.

Official references:
- https://docs.interswitchgroup.com/docs/quickteller-business
- https://docs.interswitchgroup.com/docs/getting-integration-credentials
- https://interswitchgroup.com/ug/solutions

### URA EFRIS

EFRIS is a tax/fiscalisation integration, not a payment provider. Determine the taxpayer's VAT status and whether its sector is one of the categories made mandatory by URA notice. Register the relevant taxpayer and places of business, obtain URA approval, and establish the approved e-invoicing/EFD route before claiming fiscal compliance. EFRIS-issued fiscal document number, verification code and QR data must be stored against the corresponding Opoint sale or credit/debit note. Payment success and fiscal receipt issuance are independent states: an EFRIS outage must create a fiscalisation exception and controlled retry/continuity workflow, not fabricate a fiscal document.

Official references:
- https://ura.go.ug/en/efris/
- https://ura.go.ug/en/efris-handbook/

## 9. Uganda legal and compliance gate

This operating model is configured around UGX and the Uganda provider set currently documented in Opoint. It is a technical control plan, not legal advice or proof of regulatory approval.

The National Payment Systems Act, 2020 prohibits offering payment services, operating a payment system or issuing payment instruments without the required Bank of Uganda licence, subject to the Act's exceptions. The National Payment Systems (Agents) Regulations, 2021 define an agent as contracted by a licensee and require the licensee to obtain the applicable approval before using an agent for licensed activity. Their application materials include due-diligence policy, draft agency agreement, technology description, risk assessment, AML/CFT procedures, operational manual, risk framework and pricing/revenue-sharing structure; the regulations also cover agent responsibilities, reporting and AML/CFT. This is why Opoint must record the actual licensed provider, agent appointment, permitted service, approved outlet and compliance evidence, rather than self-declare an agent relationship.

The separate 2025 Microfinance Deposit-Taking Institutions (Agent Banking) Regulations apply to the MDI agent-banking context and include their own approval and agent eligibility/due-diligence conditions. Do not treat these as interchangeable with a telecom mobile-money agent appointment. Obtain Uganda counsel and the provider's compliance team confirmation for the exact operating model, especially if Otya intends to aggregate, route, hold, safeguard, transmit or settle third-party funds in its own name.

References:
- https://ulii.org/en/akn/ug/act/2020/15/eng%402023-12-31
- https://ugandabankers.org/wp-content/uploads/2024/01/The-National-Payment-Systems-Agents-Regulations-2021.pdf
- https://ulii.org/en/akn/ug/act/si/2025/8/eng%402025-01-24
- https://bou.or.ug/financial_infrastructure_innovation

## 10. Provider configuration and secrets

Provider configuration is per provider, country, legal entity, product, branch/outlet and environment. Store non-secret metadata in versioned configuration: product enablement, base URLs, country/currency, limits, retry policy, callback route, merchant/agent account references, allowed operations, settlement timing and support contact. Store client secrets, API keys, signing secrets, certificates and disbursement credentials only in Cloudflare Secrets Store or another approved secret manager. Never put production credentials in GitHub variables, app builds, D1 rows, Firebase Remote Config, browser code, logs or Telegram.

Default all provider operations to disabled. Each activation requires all applicable gates: provider approval/contract, KYC and agent/merchant account approval, production credentials, secret-rotation owner, tested callback verification, idempotent retry tests, negative/timeout/replay tests, status enquiry, statement reconciliation, reversal procedure, per-role limits, maker-checker, monitoring, incident escalation and signed release approval. Feature flags must be independently switchable by provider/product/environment without a code deployment, but a flag can never bypass missing compliance or security gates.

## 11. Operational monitoring and customer support

Provide separate health and daily dashboards for Retail, each Mobile Money provider, each Merchant Collection provider, Billers and EFRIS. Show pending/unknown age, provider availability, callback lag, queue depth, low cash, low float, stale provider balance, settlement ageing, reconciliation variance, refund/reversal cases, failed fiscalisation and expiring KYC/agreements/certificates.

Every customer complaint or disputed operation must have a case linked to the original Opoint transaction, provider reference, timestamps, branch, operator, customer contact (masked), evidence, provider escalation ticket, action owner and resolution. Notifications (email/push/Telegram operations channel) are informational only; the user must fetch the authoritative transaction state from Opoint. Telegram remains outbound communications only and must never carry OTPs, PINs, credentials or authorisation actions.

## 12. Release sequence and acceptance gates

1. **Read-only inventory and design:** reconcile existing provider relationships, outlet accounts, cash/float ledgers, agency operations, retail cash sessions, statements and legacy records. No new live requests.
2. **Schema and simulation:** add missing account/till purpose, provider certification, outbox/inbox, callback evidence, reconciliation case, multi-tender, refund and fiscalisation records through forward-only D1 migrations. Test tenant and branch isolation.
3. **Staging adapters:** implement one adapter at a time using provider sandbox only. Each adapter has its own typed request/response mapping, credential references, signatures, status inquiry and contract tests.
4. **Provider UAT:** execute successful, declined, pending, timeout, duplicate, replay, reversal, partial settlement and provider-outage scenarios with provider support and retain evidence.
5. **Operational pilot:** enable a single approved legal entity, branch, provider outlet and limited trained operators with low limits, live monitoring and daily reconciliation. Keep other providers/products disabled.
6. **Controlled rollout:** increase limits/branches only after zero unexplained variances, completed restore rehearsal, support readiness and written provider/compliance approval.

Production acceptance requires: balanced ledger invariants; no negative float or drawer; no duplicate posting under retry/replay/concurrency; server-side company/branch/operator/till authorization; verified provider callbacks and status enquiries; full audit and immutable correction trail; reconciled provider and bank statements; testable refunds/reversals; tax/fiscalisation evidence where applicable; provider-specific runbooks; monitoring and alerting; backup and restore evidence; and explicit deployment authorization.

## 13. Current codebase baseline and gaps

The current OPoint main branch already contains useful foundations: company/branch scoping, staff work-area assignments, provider relationships and outlet accounts, operator profiles/training/SIM assignments, cash drawers and cash sessions, retail cash sales/inventory, double-entry journal invariants, provider balance observations, provider statement/message capture and a read-only agency readiness endpoint. The backend README documents forward migrations and provider execution remains disabled; the current main migration history also contains a subsequent single-company guard.

The readiness endpoint is intentionally read-only and reports MTN MoMo, Airtel Money, Quickteller and InterSwitch as not ready/not implemented. It explicitly says local records do not prove provider approval or live connectivity. The current retail write path accepts cash only. Provider-message parsing remains candidate evidence and cannot confirm success.

There is also a legacy `cloudflare-api` source tree that must be treated separately from the current backend. It contains a Quickteller Business sandbox OAuth/status-query client (no payment initiation, refund, payout or wallet operation) and an InterSwitch Marketplace Routing Bills sandbox client (fixed sandbox hostname, not wired to the current router, D1 ledger, queues or UI; sandbox payment submission is disabled by default). These modules are not proof of production integration or partner approval. Audit their contract tests and reuse only the safe, documented parts after reconciling their request/response semantics with the current OPoint payment-intent and ledger model. Do not run a second legacy payment API alongside the private OPoint backend.

Therefore this work must extend the existing foundations rather than create a second ledger or bypass the current safety gates. The remaining implementation includes a compatibility audit and migration/retirement decision for the legacy sandbox clients; provider-specific production/sandbox adapters; trusted callback inbox; payment attempt lifecycle; automated status enquiry; merchant collection tenders; statement matching and settlement; reversal/refund flows; full reconciliation; EFRIS where legally required; provider certification; and expanded workforce/retail UI. No live money movement is available merely because this document or a staging build is merged.
