# Atlas

Target release: **Otya ecosystem v1.0.0** (not yet a production release). See the [coordinated release contract](https://github.com/OtyaHQ/OEnd/blob/main/docs/V1_SYSTEM_CONTRACT.md).

**Business operations, retail and financial services — by Otya.**

Atlas is the private, web-only business management dashboard in the Otya ecosystem. There is no current Atlas Android application. It brings retail operations, inventory, cash management, external agency recordkeeping, bill-service reconciliation, staff operations and financial reporting into one secure, responsive staff and management dashboard.

Atlas is a private workspace within the single Otya brand. Otya Holdings Limited is the intended parent entity; do not present it as incorporated until registration is complete. Existing technical identifiers remain in place for compatibility.

## Brand identity

See [Otya brand usage](docs/BRANDING.md) for the approved shared master artwork, palette and naming rules. The [ecosystem naming standard](https://github.com/OtyaHQ/OEnd/blob/main/docs/architecture/ECOSYSTEM_NAMING_STANDARD.md) distinguishes Atlas from technical OPoint/OWeb identifiers.

## Company-only deployment

Atlas and its browser implementation are private software for Otya's own operations. They use OID identity, the OEnd gateway, the private Atlas API and the existing Cloudflare resources. There is no customer-hosted distribution, multi-company signup or standalone customer installation in scope. Otya Client is the separate Android-only customer application maintained in OEnd, with no customer website; the public Otya website is for information and verified downloads only; non-business media features are excluded from the release while historical records remain protected. See the [canonical Otya architecture index](https://github.com/OtyaHQ/OEnd/blob/main/docs/architecture/README.md).

Atlas owns company membership, branch permissions, retail, inventory and financial records. Atlas Web (historical implementation name OWeb) is the authenticated browser channel for Atlas and never accesses the company database directly. Authorized staff join by invitation; only the separately authorized founder can perform one-time provisioning of an empty installation. Keep existing product data and runtime boundaries intact.

## Product principles

- Financial correctness before convenience.
- Server-authoritative balances and transaction states.
- Every financial action is authenticated, authorised, idempotent and auditable.
- Provider timeouts remain unresolved until a trusted status check or callback resolves them.
- Shop cash, customer collections and provider float are separate records.
- Business data is company-scoped and never shared with retired media systems.
- The browser workspace should remain useful on unstable networks, but offline drafts are not treated as settled financial transactions.
- Configuration is managed by secure backend controls; dashboard security fixes require a verified web deployment.

## Product scope

- Retail POS, products, stock, suppliers, purchases, sales, receipts, returns and refunds.
- Business branches, staff, permissions, shift handover and approvals.
- Cashbook, cash drawer, provider float, commissions and reconciliation.
- Mobile-money agency flows for supported providers.
- Airtime, data and bill-payment workflows.
- Payment provider integrations and verified webhook processing.
- Financial journal, audit history, reporting and export.
- Notifications, real-time operational updates and incident alerts.

Provider integrations are independent and must not be conflated: Quickteller Business and InterSwitch Marketplace Routing are separate products. MTN MoMo, Airtel Money and EFRIS also require their own credentials, contracts, environment configuration and approval.

**Operating standard:** [Agency, retail, tills, provider integrations, reconciliation and controls](docs/AGENCY_RETAIL_PROVIDER_OPERATING_MODEL.md).

**Implementation gaps:** [Product gap register, release blockers and delivery roadmap](docs/PRODUCT_GAP_REGISTER_AND_IMPLEMENTATION_ROADMAP.md).

## Application entry points

- Corporate website: https://otya.site
- Atlas sandbox: https://atlas-staging.otya.site — deployed, owner-restricted entry page; dashboard sign-in and write acceptance remain outstanding. See [sandbox acceptance](docs/ATLAS_SANDBOX.md) and [phone acceptance gates](docs/PHONE_ACCEPTANCE.md). No production staff URL is declared operational.
- API gateway: https://api.otya.site/v1/opoint

Atlas is a company workspace. A person may have an Otya ID without having access to a company. OID authenticates the person; Atlas separately checks active company membership, branch access, role and financial permissions. Staff use OID-backed authentication and Atlas membership checks; a Cloudflare account is not an authorization requirement.

Legacy media accounts retain existing identity and recovery rights but do not grant Atlas company membership.

## Current production technology ownership

| Capability | Primary owner |
|---|---|
| API and business rules | Cloudflare Workers |
| Financial and business records | Atlas Cloudflare D1 |
| Private documents and receipts | Atlas Cloudflare R2 |
| Background event delivery | Cloudflare Queues |
| Authenticated live sessions | Cloudflare Durable Objects / WebSockets |
| Customer push delivery | Otya Client only; dedicated Otya project and server-side delivery adapter, not the historical OPoint Firebase project |
| Transactional email | Resend through Otya ID / approved Atlas services |
| Source control and release gates | OtyaHQ GitHub organization |

Firebase is approved for optional Otya Client push, not Atlas identity or business data. The old OPoint Android registration is historical; do not provision new staff-client Firebase secrets or repurpose its project. See [Otya Client Firebase setup](https://github.com/OtyaHQ/OEnd/blob/main/docs/operations/OTYA_CLIENT_FIREBASE_SETUP.md).

## Identity and security

Otya ID provides shared account identity, verified-email sign-in and authenticator-based two-step verification. Atlas owns company membership, branch scope, role permissions and financial authorisation. Telegram is an outbound Otya communications channel for operational notifications, announcements and events only; it is not used for account linking, identity, sign-in or OTP delivery. Never send, collect or log mobile-money PINs or transaction OTPs through Telegram.

Never commit API tokens, service-account keys, provider credentials, signing keys, PINs or production data. Keep secrets in the approved runtime secret store; never embed them in application code. Do not expose raw provider payloads or sensitive customer references in logs.

## Communications identity

**Otya** is the shared sender identity for Atlas transactional emails and approved ecosystem notices. Staff invitations and membership lifecycle notices are delivered through OID/Resend; Atlas never receives or embeds the Resend API key.

Phone SMS verification is **Atlas-only**. An authenticated person must have an active Atlas company membership before the Atlas API forwards a phone-verification request to OID through the private service binding. The flow uses the `A1234` verification code and EgoSMS as transport only. It does not enable phone login, phone password recovery or marketing SMS. Legacy applications do not use this SMS capability.

Public product routes are `/v1/opoint/account/phone/request` and `/v1/opoint/account/phone/verify`; the OID phone routes are private service-binding routes only. The rollout remains disabled until dedicated service-secret bindings, the OID migration, provider sender approval and controlled staging acceptance are complete.

See the [Otya Standard](https://github.com/OtyaHQ/OEnd/blob/main/docs/architecture/COMMUNICATIONS_STANDARD.md).

## Financial safety rules

- Store UGX values as integer whole-shilling amounts. Do not use floating-point arithmetic for money.
- Post balanced double-entry journal records atomically with the financial state change.
- Never edit posted journal entries; correct them through controlled reversals.
- Require an idempotency key for every money-moving request and provider event.
- Verify webhook signatures before processing and de-duplicate by provider event ID.
- A timeout is not a failure. Keep the state pending/unknown and query the provider before retrying.
- A notification is never proof of payment completion. The dashboard fetches the authoritative state from Atlas.
- Apply company and branch scope on the server on every tenant-owned query.
- Keep sandbox and production credentials, URLs, queues and provider configurations separate.

## Development status

This repository is being rebuilt as a clean company-owned product foundation. Existing code and resources are treated as migration references, not proof of production readiness.

No live customer money movement is authorised by this repository. Use synthetic records and provider sandboxes until the financial, security, provider and reconciliation release gates pass.

## Repository layout

- `cloudflare-api/` — existing API code under audit and rebuild.
- `apps/client/` — historical Flutter staff prototype; not an active Atlas or Otya Client release target.
- `docs/` — architecture, provider contracts, security and operational runbooks.
- `foundation/` — clean schema and migration baseline, developed separately from legacy migrations.

## Engineering release gates

A release must pass schema/migration validation, API and authorization tests, financial invariant tests, provider sandbox scenarios, webhook replay and signature tests, failure/retry tests, canonical web dashboard analysis and build checks; historical staff prototype regression checks are not release targets, dependency/security scans, backup/restore evidence and a reviewed deployment plan.

See [Architecture](docs/ARCHITECTURE.md), [Firebase setup](docs/FIREBASE_SETUP.md) and [Security](SECURITY.md).


## Offline operation

Atlas is for Otya's own company only. The browser dashboard uses the existing Atlas API, OID and company membership boundary. On unreliable networks, encrypted, expiring retail drafts may be queued for authorised server reconciliation; a draft is not a finished sale, journal entry, payment, or provider-confirmed operation. Never execute provider transactions offline. Company-owned server recovery rehearsals are in scope; customer-hosted distribution, bypassing authoritative OID, and public company signup remain outside scope.

## Company-owned server rehearsal

See [private Atlas HTTP recovery rehearsal](docs/architecture/PRIVATE_HTTP_REHEARSAL.md) for local read-only access to synthetic SQLite data without Cloudflare runtime. Production remains unchanged until recovery and release gates pass.


## Current operating boundary (28 December 2026)

Atlas collects payment for Otya's own retail goods only through an authorized merchant collection route once verified. Mobile-money cash-in/out, airtime, data and bills are performed on official agent SIMs, phones or provider portals; Atlas records and reconciles them, not initiates them. No customer wallet or stored value. O is one shared internal AI service; authorized staff features may use bounded recommendations, never financial execution.
