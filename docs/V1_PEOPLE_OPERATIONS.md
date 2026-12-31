# One Atlas staff lifecycle

Staff navigation has account access and employment records. Both use the existing company membership, HR tables, and OID identity. Registration does not create an independent identity, and an employment record is linked to the approved membership. Preboarding may start while access is pending; employment activation requires a hire date and active membership. A suspended employee returns through employment review first, then separate account restoration. Termination revokes access. Staff account lifecycle notices use the existing durable outbox, not a second mail system.

The browser-to-backend proxy only permits explicit HR views, paths, actions and payload fields. The upstream enforces Owner/Admin roles and company scoping. HR documents reference already stored private files; no new public upload route or external personnel database is created.
