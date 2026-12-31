# Atlas private company provisioning

## Installation boundary

This Atlas installation is private internal software for one Otya company. It is not a multi-tenant SaaS product, does not onboard unrelated companies, and must not offer self-service company creation to the public.

The production database is protected by a database-level unique index named `companies_single_company_guard`. The API also rejects a second company-creation request after the first company has been provisioned. The API checks for an idempotency replay before rejecting a new company, so a safe retry of the original successful request remains idempotent.

## First-time owner provisioning

Otya is an existing, private single-company installation. Neither browser workspace offers company creation. Both browser creation endpoints return 410; employees sign in with OID and link a management-created staff registration if they do not already have an active membership. The backend bootstrap capability is retained solely for explicitly authorized recovery or isolated installation rehearsal, never routine onboarding. The existing company, memberships and governance records are preserved.

Before first-owner provisioning is enabled, an operator must verify the founder's exact OID `user_id` from a trusted OID account record and provision that value as the Cloudflare Secrets Store binding `OTYAPOINT_BOOTSTRAP_OWNER_ID` on the canonical `opoint` Worker. Never accept an email, role, user ID or owner flag from the browser as proof of authority. The backend compares the OID-verified `user_id` with this server-side allowlist and fails closed when the binding is absent or does not match. The secret value is not committed to GitHub, embedded in the dashboard or passed to the browser. Do not infer this identity from a GitHub account.

The first successful operation creates the company in `SETUP` status, its owner membership, primary branch, main stock location, baseline ledger accounts, cash drawer, audit event and idempotency record in one D1 batch. The backend derives the owner subject and email only from the verified OID response. The owner must complete legal, policy and operating setup before the company is activated.

Keep `OTYAPOINT_BOOTSTRAP_OWNER_ID` bound after the first successful bootstrap so a retry with the original OID identity and idempotency key can safely replay its recorded result. The API and the database-level `companies_single_company_guard` reject every new company-creation request after the first company exists. The binding is an identity allowlist, not a session credential; protect it in Cloudflare Secrets Store and never expose its value. Any future ownership transfer or recovery must use a separately controlled operational procedure, not routine company creation. Do not create a second company to test onboarding, demos or staging. Use isolated test resources for those tests.

## Staff onboarding

Only actual hired workers or approved contractors may be registered. Management enters their full name, personal verified email, role and branch. The employee signs in with OID and links the registration; no invitation email or code is required. Linking creates a pending membership; an Owner/Admin must independently verify employment and activate access. Registrations expire after 48 hours. Older emailed invitations remain redeemable until expiry or revocation.

Keep these distinct:
- Otya ID identity and company membership role;
- employment type and employment status;
- department, job position and reporting relationship;
- branch assignment;
- work-area assignment and duty role;
- provider-specific operator approval and permissions.

A job title or department does not automatically grant administrator access. Retail access must not grant Mobile Money access, and provider operator permissions require their own approval gates.

## Company configuration and operating gates

The current company defaults are Uganda (`UG`), UGX and `Africa/Kampala`. Do not advertise country-neutral company provisioning. The company remains in `SETUP` until the owner has confirmed the legal entity, required registrations, policies, premises and operating controls.

Payments, provider execution, bill payments, airtime/data, EFRIS submission and other external execution remain disabled until the relevant provider contracts, regulatory obligations, security controls and operational acceptance tests have been verified. Never enable these through an onboarding form or a client-controlled flag.

## Data and privacy controls

Use OID for identity and MFA, Atlas D1 for company/workforce operations, private R2 storage for approved documents and OEnd/Resend for transactional notifications. Telegram is for announcements, posts, releases and events only; it is not an authentication, account-linking or OTP channel.

Collect only information needed for a defined employment or operational purpose. Do not upload national identity documents, medical information, bank details, payroll data or other sensitive employee records until lawful basis, access controls, retention, deletion and audit requirements have been reviewed.

## Security invariants

- The first company is provisioned only by an owner-authorised, verified Otya ID identity.
- The API derives the acting identity from OID; request-body identity fields are never trusted.
- Company creation is idempotent and atomic.
- The database unique index is the final single-company enforcement layer.
- The API rejects any attempt to create another company after the first is present.
- A staging or test environment uses separate D1, credentials and identity bindings.
- No fake employees or test invitations are created in production.
- Company activation and financial/provider execution require separate explicit release gates.
- Every membership, assignment, permission and privileged action is auditable.

## V1 staff lifecycle and onboarding presentation

- Management registers a hired worker once. The register shows account linking, expiry and review status; older email-based records retain delivery history.
- Linking a staff registration creates a pending membership. The staff directory is the review queue. Before approval, the manager verifies the person's identity and employment through the approved process and records a meaningful reason; no raw national ID or documents should be entered in this form.
- Activation is not permission to execute provider transactions. Duty assignments remain separate, branch-scoped and auditable. Suspension or revocation follows the existing backend cascade rules.
- If a registration POST fails after database persistence, refresh the actual records before retrying. Revoke a failed or expired pending record before issuing a replacement. Never reuse a token or automatically replay an uncertain write.
- The same workspace and theme must be built for staging and production; keep all data and secrets isolated. Do not expose Atlas in public navigation or run the historical Supabase staff flow as a second production onboarding system.

### Compatibility and deployment

Direct registrations reuse the existing invitation lifecycle table, audit events, email uniqueness constraint and staff membership. The server-generated `registration-v1-` ID prefix distinguishes the direct path; the random digest is not delivered to anyone. Existing invitation URLs are retained for legacy redemption only in the normal UI. Deploy the backend before the dashboard; verify both on staging before promoting the same commit to production. Employee profiles, departments and work assignments remain in the existing HR backend; no second employee database is needed.
