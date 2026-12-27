-- One append-only staff acknowledgement for a full retail basket.
-- This is not customer identity, serialized-unit proof, or settlement.
CREATE TABLE retail_handover_events (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  sale_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_fingerprint TEXT NOT NULL,
  items_json TEXT NOT NULL CHECK (json_valid(items_json) AND json_type(items_json)='array' AND json_array_length(items_json) BETWEEN 1 AND 40),
  recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(company_id,branch_id) REFERENCES branches(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,sale_id) REFERENCES sales(company_id,id) ON DELETE RESTRICT,
  UNIQUE(company_id,sale_id),
  UNIQUE(company_id,branch_id,idempotency_key)
);
CREATE TRIGGER retail_handover_scope_guard
BEFORE INSERT ON retail_handover_events
WHEN NOT EXISTS (
  SELECT 1 FROM sales s WHERE s.company_id=NEW.company_id AND s.id=NEW.sale_id
    AND s.branch_id=NEW.branch_id AND s.status='COMPLETED'
) BEGIN
  SELECT RAISE(ABORT,'HANDOVER_COMPLETED_SALE_SCOPE_REQUIRED');
END;
CREATE TRIGGER retail_handover_quantity_guard
BEFORE INSERT ON retail_handover_events
WHEN EXISTS (
  SELECT 1 FROM json_each(NEW.items_json) i
  WHERE i.type<>'object' OR json_type(i.value,'$.sku') IS NOT 'text'
     OR json_type(i.value,'$.quantity') IS NOT 'integer' OR json_extract(i.value,'$.quantity')<=0
     OR NOT EXISTS (SELECT 1 FROM sale_lines l WHERE l.company_id=NEW.company_id
         AND l.sale_id=NEW.sale_id AND l.sku_snapshot=json_extract(i.value,'$.sku'))
) OR EXISTS (
  SELECT 1 FROM json_each(NEW.items_json) i
  GROUP BY json_extract(i.value,'$.sku') HAVING COUNT(*)<>1
) OR EXISTS (
  SELECT 1 FROM sale_lines l WHERE l.company_id=NEW.company_id AND l.sale_id=NEW.sale_id
  GROUP BY l.sku_snapshot
  HAVING SUM(l.quantity)<>COALESCE((SELECT json_extract(i.value,'$.quantity') FROM json_each(NEW.items_json) i
         WHERE json_extract(i.value,'$.sku')=l.sku_snapshot),0)
) BEGIN
  SELECT RAISE(ABORT,'HANDOVER_QUANTITIES_MUST_MATCH_SALE');
END;
CREATE TRIGGER retail_handover_no_update
BEFORE UPDATE ON retail_handover_events
BEGIN
  SELECT RAISE(ABORT,'HANDOVER_APPEND_ONLY');
END;
CREATE TRIGGER retail_handover_no_delete
BEFORE DELETE ON retail_handover_events
BEGIN
  SELECT RAISE(ABORT,'HANDOVER_APPEND_ONLY');
END;

-- Checksum covers the DDL above and excludes this migration-ledger insert.
INSERT INTO opoint_schema_migrations (version, checksum_sha256, applied_at)
VALUES ('0018_retail_handover', '8e5a52f8177d07436dce849d3aac1e36fd313c96c6580cc3b9b4332f4776eec2', CURRENT_TIMESTAMP);
