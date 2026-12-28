# Phone acceptance — Atlas Web

Atlas Web is the private staff application. The owner must be able to exercise it from an ordinary Android browser, without USB forwarding, a computer, or developer tools. Atlas is web-only. Otya Client remains the separate Android-only customer application, with no customer web app.

## Known deployment boundary (28 December 2026)

The historical `opoint.otya.site` address was not attached to a Worker in the inspected Cloudflare domain inventory and did not load. The deployed private dashboard staging Worker binds to isolated OID and Atlas staging Workers. The owner-restricted HTTPS entry point is https://atlas-staging.otya.site. The Cloudflare Access email-code page has been reached, but dashboard identity sign-in is not verified. Real staging OID OTP delivery is not configured. OID's inspected staging source deliberately rejects login OTP and signup routes; Atlas staging source allows only limited identity/health reads. The staging database is initially empty. See [the sandbox runbook](ATLAS_SANDBOX.md); do not represent the entry page as completed acceptance.

## Required before distributing a real staging address

- Retain the existing HTTPS, access-restricted test hostname through the approved deployment workflow. Keep the private identity and API Workers unexposed. Verify the exact dashboard build and service bindings.
- Implement and verify the staging identity flow for an explicitly invited tester, with scoped test-only email transport and server-side secret handling. Do not reuse production password, JWT, database or provider credentials. Do not weaken authentication or publish fixture OTPs. Make registration and sign-in behavior clear.
- Seed only synthetic company, branches, roles, and operational records; retain full server-side role and tenant authorization. Keep real payments/MTN/Airtel/Quickteller and financial settlement disabled.
- Verify real phone access, OTP receipt/verification, session renewal, company invitation, authorized and unauthorized roles, management navigation, inventory, receipts, reconciliation, and error recovery on mobile. Test slow 4G, reload, and sign-out; prove no production data was changed.
- An automated smoke rehearsal is not acceptance unless the owner can independently use the delivered URL. Do not publish a placeholder or use production as a substitute for staging.
