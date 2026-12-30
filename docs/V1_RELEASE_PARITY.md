# Atlas V1 release parity

Status: release candidate, not production-certified.

## One product, two isolated environments

Both dashboard targets use the same canonical /workspace application, design, routes, permissions, accessibility fixes, and dashboard toolchain from a single reviewed Git commit. There is no separate production frontend fork.

| Boundary | Staging | Production candidate |
|---|---|---|
| Build mode | staging | atlas-production |
| Dashboard Worker | atlas-dashboard-staging | atlas-dashboard |
| Identity Worker | oid-staging | oid |
| Business API Worker | atlas-api-staging | opoint |
| Account data | Synthetic company and test users only | Authorized Otya staff and real company records |
| Dashboard hostname | atlas-staging.otya.site (existing Access gate) | Not provisioned; requires private access and acceptance |

Default Vite development/production/test modes select staging, never the production target. Production previews and both public workers.dev URLs are disabled. CI builds both modes from the same checkout without Cloudflare credentials. CI is not a deployment or acceptance record.

## V1 stability gate

- Freeze new feature development until V1 passes staging and production acceptance. Fix defects, security, usability, performance and operational reliability first.
- Review the exact commit and verify all CI results, both builds, backend schema and API contracts. Record the commit, generated Worker versions and rollback versions in the release record.
- Stage deployment first using the existing explicitly approved staging workflow. Verify the Access boundary, OTP delivery, role isolation, inventory, sales, receipts, reconciliation, responsive phone navigation, error and empty states, and no provider transaction execution.
- Verify production API/identity health, authorization and intended bindings; verify backup completion and restore against an isolated environment before migrations.
- Do not expose the production dashboard until its private access policy and authenticated staff membership are verified, including negative tests for anonymous and unauthorized requests. Provisioning and deployment require a separate reviewed release operation.
- Keep staging and production databases, sessions, API tokens and provider credentials isolated. Never clone real company or customer data into staging.
- Compare key dashboard screenshots, keyboard navigation, mobile layout, API responses, observed errors and latency in both environments. The environment badge and real versus synthetic records may differ; workflows and navigation must match.
- Provider execution and payments remain disabled unless separately authorized and accepted. Atlas is company operations software, not a wallet or payment processor.
- If a gate fails, stop promotion, preserve evidence, and roll back to the previous known-good version as appropriate.

The customer-facing Otya website is informational only; the private Atlas workspace is not a public customer portal. A production dashboard candidate build does not certify live deployment, backup restoration, SMS or end-to-end use.
