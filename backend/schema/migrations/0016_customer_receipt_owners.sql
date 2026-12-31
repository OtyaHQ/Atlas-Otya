-- Automatic account-owned receipts. No claim codes, no stored phone, no historical backfill.
CREATE TABLE IF NOT EXISTS customer_receipt_owners (
  company_id TEXT NOT NULL,
  receipt_id TEXT NOT NULL,
  identity_subject TEXT NOT NULL CHECK(length(identity_subject) BETWEEN 1 AND 128),
  assigned_by TEXT NOT NULL CHECK(length(assigned_by) BETWEEN 1 AND 128),
  assigned_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(company_id,receipt_id),
  FOREIGN KEY(company_id,receipt_id) REFERENCES issued_receipts(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_customer_receipt_owner_subject
  ON customer_receipt_owners(identity_subject,company_id,assigned_at);
CREATE TRIGGER IF NOT EXISTS customer_receipt_owner_insert_guard
BEFORE INSERT ON customer_receipt_owners
BEGIN
  SELECT CASE WHEN NOT EXISTS(
    SELECT 1 FROM issued_receipts r JOIN sales s ON s.company_id=r.company_id AND s.id=r.source_id
      WHERE r.company_id=NEW.company_id AND r.id=NEW.receipt_id AND r.issue_status='ISSUED'
        AND r.receipt_kind='RETAIL_SALE' AND r.source_type='SALE' AND s.status='COMPLETED'
        AND s.branch_id=r.branch_id AND s.total_amount=r.total_amount
        AND s.actor_id=NEW.assigned_by AND r.issued_by=NEW.assigned_by
  ) THEN RAISE(ABORT,'AUTOMATIC_RECEIPT_REQUIRES_COMPLETED_RETAIL_SALE') END;
END;
CREATE TRIGGER IF NOT EXISTS customer_receipt_owners_immutable
BEFORE UPDATE ON customer_receipt_owners
BEGIN SELECT RAISE(ABORT,'RECEIPT_OWNER_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS customer_receipt_owners_retained
BEFORE DELETE ON customer_receipt_owners
BEGIN SELECT RAISE(ABORT,'RECEIPT_OWNER_RETAINED'); END;

-- Checksum covers the DDL above and excludes this migration-ledger insert.
INSERT INTO opoint_schema_migrations (version, checksum_sha256, applied_at)
VALUES ('0016_customer_receipt_owners', 'dad16cdd10f9567d1d277a20181e73ad093ec7d2290ffc07474c59a18c9dbbfd', CURRENT_TIMESTAMP);
