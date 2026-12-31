-- Proposed additive schema. Not in the deployed migration chain until the
-- existing 0016-0020 receipt/retail drafts are reconciled and release-approved.
CREATE TABLE guest_receipt_links (
  company_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  receipt_id TEXT NOT NULL,
  receipt_number TEXT NOT NULL,
  token_digest TEXT NOT NULL UNIQUE CHECK(length(token_digest)=64),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK(expires_at=created_at+604800),
  failed_attempts INTEGER NOT NULL DEFAULT 0 CHECK(failed_attempts BETWEEN 0 AND 5),
  revoked_at INTEGER,
  consent_version TEXT NOT NULL DEFAULT 'PRINT_SMS_V1' CHECK(consent_version='PRINT_SMS_V1'),
  send_state TEXT NOT NULL DEFAULT 'RESERVED' CHECK(send_state IN ('RESERVED','ACCEPTED','DELIVERY_UNKNOWN')),
  send_status_at INTEGER,
  created_by TEXT NOT NULL,
  PRIMARY KEY(company_id,receipt_id),
  FOREIGN KEY(company_id,receipt_id) REFERENCES issued_receipts(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,branch_id) REFERENCES branches(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX guest_receipt_links_expiry ON guest_receipt_links(expires_at);
