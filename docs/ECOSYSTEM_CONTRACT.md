# Otya ecosystem integration contract — Atlas
Updated 27 December 2026. This is the current product boundary, not evidence that all integrations are deployed. Historical product names and service maps are superseded. See the [current ecosystem naming standard](https://github.com/OtyaHQ/OEnd/blob/main/docs/architecture/ECOSYSTEM_NAMING_STANDARD.md).

## System map
- **Otya** — public customer application for account, own purchase receipts and notices. The corporate website is informational, not a shopping or staff portal.
- **OID** — the single identity authority, underlying Otya sign-in. It verifies identity and manages sessions and OTPs. Identity alone does not grant Atlas access.
- **OEnd** — the canonical API gateway and shared operations. New clients use https://api.otya.site/v1; Atlas routes use /v1/atlas once deployed. Existing /v1/opoint paths are compatibility only. Do not expose individual Workers.
- **Atlas** — private Otya company-only business system for staff and management. Atlas owns the operational database and server-authorized business rules. Atlas Web uses server-protected sessions and the API, never a privileged database connection.
- **O** — privileged owner intelligence; cannot bypass the API, permissions or approvals.
- **OBackup** — private recovery service. **OHub** — reviewed documentation.
- Retired media is not a product or dependency. Historical data remains subject to retention and recovery review.

## Authoritative ownership
| Data | Owner |
| --- | --- |
| Identity, verified contact details and sessions | OID |
| Staff, roles, branches, products, stock, sales, receipts, returns and agency records | Atlas |
| Customer inbox, external routing and controlled integration orchestration | OEnd |
| Public documentation and assets | Otya/OHub |
| Owner-only AI action records | O |
| Recovery manifests and archives | OBackup |

Customer receipt ownership is recorded by Atlas; only the authorized customer can read their own records through the OEnd gateway. Phone proof comes from OID, not a cloud push provider. Customer data must not grant access to staff screens or company financial records. External providers are replaceable delivery or official agency rails, never a second customer identity or business ledger.

## Communication and security invariants
1. OID verifies signed identity and active session as required. Atlas resolves active membership, branch, role and work-area from its own records.
2. Business operations use Atlas's owning database and atomic financial/stock/audit writes. No browser, mobile app or other service writes directly to business tables.
3. Versioned API responses and durable idempotent events are the only cross-service interfaces. Queue delivery is not proof of financial settlement.
4. Explicit authorization, request validation, scoped service credentials, audit actor, reason, request ID and idempotency are required for privileged operations.
5. Retail and agency records remain separately reconciled. Atlas records provider evidence; it is not a wallet, payment operator or independent telecom/payment execution engine.
6. No secret values, national identifiers, OTPs or sensitive payment payloads in public source, event payloads, logs or push notifications.

## Portability
Keep API contracts, versioned migrations, business logic and identity ownership independent of the hosting provider. Cloudflare is the current host; local/portable SQLite rehearsals are not a production migration or proof of arbitrary database support. Any alternative host requires tested adapters, equivalent authorization, verified archives/restores and a controlled cutover. No third-party company installation or multi-tenant SaaS distribution is intended.

## Rollout
Retain actual deployed identifiers, Android IDs, signature keys, stored event names, database identities and historical records until a dependency-checked migration is verified. Do not rename identifiers by global substitution. Validate staging and current exact-head CI, additive migrations, service bindings, authorized physical device acceptance, provider approval and rollback before live use.
