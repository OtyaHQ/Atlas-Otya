-- Additive unit registration, sale allocation and partial pickup records.
CREATE TABLE retail_serial_units (
 id TEXT PRIMARY KEY, company_id TEXT NOT NULL, branch_id TEXT NOT NULL, product_id TEXT NOT NULL,
 serial TEXT NOT NULL CHECK(length(serial) BETWEEN 3 AND 64), actor_id TEXT NOT NULL,
 registered_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(company_id,branch_id) REFERENCES branches(company_id,id),
 FOREIGN KEY(company_id,product_id) REFERENCES products(company_id,id),
 UNIQUE(company_id,serial), UNIQUE(company_id,id)
);
CREATE INDEX idx_retail_serial_product_branch ON retail_serial_units(company_id,product_id,branch_id);
CREATE TABLE retail_serial_allocations (
 id TEXT PRIMARY KEY, company_id TEXT NOT NULL, sale_id TEXT NOT NULL, unit_id TEXT NOT NULL,
 allocated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(company_id,sale_id) REFERENCES sales(company_id,id),
 FOREIGN KEY(company_id,unit_id) REFERENCES retail_serial_units(company_id,id),
 UNIQUE(company_id,unit_id), UNIQUE(company_id,id)
);
CREATE INDEX idx_retail_serial_sale ON retail_serial_allocations(company_id,sale_id);
CREATE TRIGGER retail_serial_registration_guard BEFORE INSERT ON retail_serial_units
WHEN NOT EXISTS (SELECT 1 FROM products p WHERE p.company_id=NEW.company_id AND p.id=NEW.product_id AND p.track_stock=1 AND p.status='ACTIVE')
 OR (SELECT COUNT(*) FROM retail_serial_units u WHERE u.company_id=NEW.company_id AND u.branch_id=NEW.branch_id AND u.product_id=NEW.product_id AND NOT EXISTS(SELECT 1 FROM retail_serial_allocations a WHERE a.company_id=u.company_id AND a.unit_id=u.id))
 >= COALESCE((SELECT SUM(m.quantity_delta) FROM stock_movements m JOIN inventory_locations l ON l.company_id=m.company_id AND l.id=m.location_id WHERE m.company_id=NEW.company_id AND m.product_id=NEW.product_id AND l.branch_id=NEW.branch_id AND l.code='MAIN' AND l.status='ACTIVE'),0)
BEGIN SELECT RAISE(ABORT,'SERIAL_REQUIRES_AVAILABLE_STOCK'); END;
CREATE TRIGGER retail_serial_allocation_guard BEFORE INSERT ON retail_serial_allocations
WHEN NOT EXISTS (SELECT 1 FROM retail_serial_units u JOIN sales s ON s.company_id=u.company_id AND s.id=NEW.sale_id AND s.branch_id=u.branch_id
 JOIN sale_lines l ON l.company_id=s.company_id AND l.sale_id=s.id AND l.product_id=u.product_id
 WHERE u.company_id=NEW.company_id AND u.id=NEW.unit_id AND s.status='COMPLETED'
 AND NOT EXISTS (SELECT 1 FROM issued_receipts r WHERE r.company_id=s.company_id AND r.source_type='SALE' AND r.source_id=s.id))
BEGIN SELECT RAISE(ABORT,'SERIAL_ALLOCATION_SCOPE_REQUIRED'); END;
CREATE TRIGGER retail_serial_receipt_guard BEFORE INSERT ON issued_receipts
WHEN NEW.source_type='SALE' AND EXISTS (
 SELECT 1 FROM sale_lines l WHERE l.company_id=NEW.company_id AND l.sale_id=NEW.source_id
 AND EXISTS (SELECT 1 FROM retail_serial_units u WHERE u.company_id=l.company_id AND u.product_id=l.product_id)
 AND l.quantity<>(SELECT COUNT(*) FROM retail_serial_allocations a JOIN retail_serial_units u ON u.company_id=a.company_id AND u.id=a.unit_id WHERE a.company_id=l.company_id AND a.sale_id=l.sale_id AND u.product_id=l.product_id)
)
BEGIN SELECT RAISE(ABORT,'SERIAL_ALLOCATION_QUANTITY_REQUIRED'); END;
CREATE TABLE retail_pickup_events (
 id TEXT PRIMARY KEY, company_id TEXT NOT NULL, branch_id TEXT NOT NULL, sale_id TEXT NOT NULL,
 actor_id TEXT NOT NULL, idempotency_key TEXT NOT NULL, request_fingerprint TEXT NOT NULL,
 items_json TEXT NOT NULL CHECK(json_valid(items_json) AND json_type(items_json)='array' AND json_array_length(items_json) BETWEEN 1 AND 40),
 recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(company_id,branch_id) REFERENCES branches(company_id,id),
 FOREIGN KEY(company_id,sale_id) REFERENCES sales(company_id,id),
 UNIQUE(company_id,branch_id,idempotency_key), UNIQUE(company_id,id)
);
CREATE INDEX idx_retail_pickup_sale ON retail_pickup_events(company_id,sale_id);
CREATE TABLE retail_pickup_serials (
 company_id TEXT NOT NULL, event_id TEXT NOT NULL, allocation_id TEXT NOT NULL,
 FOREIGN KEY(company_id,event_id) REFERENCES retail_pickup_events(company_id,id),
 FOREIGN KEY(company_id,allocation_id) REFERENCES retail_serial_allocations(company_id,id),
 PRIMARY KEY(company_id,allocation_id)
);
CREATE TRIGGER retail_pickup_scope_guard BEFORE INSERT ON retail_pickup_events
WHEN EXISTS(SELECT 1 FROM retail_handover_events h WHERE h.company_id=NEW.company_id AND h.sale_id=NEW.sale_id)
 OR NOT EXISTS(SELECT 1 FROM sales s WHERE s.company_id=NEW.company_id AND s.id=NEW.sale_id AND s.branch_id=NEW.branch_id AND s.status='COMPLETED')
BEGIN SELECT RAISE(ABORT,'PICKUP_SCOPE_OR_LEGACY_HANDOVER'); END;
CREATE TRIGGER legacy_handover_pickup_guard BEFORE INSERT ON retail_handover_events
WHEN EXISTS(SELECT 1 FROM retail_pickup_events e WHERE e.company_id=NEW.company_id AND e.sale_id=NEW.sale_id)
 OR EXISTS(SELECT 1 FROM retail_serial_allocations a WHERE a.company_id=NEW.company_id AND a.sale_id=NEW.sale_id)
BEGIN SELECT RAISE(ABORT,'PICKUP_WORKFLOW_REQUIRED'); END;
CREATE TRIGGER retail_pickup_quantity_guard BEFORE INSERT ON retail_pickup_events
WHEN EXISTS(
 SELECT 1 FROM json_each(NEW.items_json) i
 WHERE i.type<>'object' OR json_type(i.value,'$.sku') IS NOT 'text'
 OR json_type(i.value,'$.quantity') IS NOT 'integer' OR json_extract(i.value,'$.quantity')<=0
 OR json_extract(i.value,'$.quantity') + COALESCE((SELECT SUM(json_extract(old.value,'$.quantity')) FROM retail_pickup_events e,json_each(e.items_json) old WHERE e.company_id=NEW.company_id AND e.sale_id=NEW.sale_id AND json_extract(old.value,'$.sku')=json_extract(i.value,'$.sku')),0)
 > COALESCE((SELECT SUM(l.quantity) FROM sale_lines l WHERE l.company_id=NEW.company_id AND l.sale_id=NEW.sale_id AND l.sku_snapshot=json_extract(i.value,'$.sku')),0)
) OR EXISTS(SELECT 1 FROM json_each(NEW.items_json) i GROUP BY json_extract(i.value,'$.sku') HAVING COUNT(*)<>1)
BEGIN SELECT RAISE(ABORT,'PICKUP_EXCEEDS_REMAINING_QUANTITY'); END;
CREATE TRIGGER retail_pickup_serial_guard BEFORE INSERT ON retail_pickup_events
WHEN EXISTS(
 SELECT 1 FROM json_each(NEW.items_json) i
 WHERE (CASE WHEN EXISTS(SELECT 1 FROM retail_serial_allocations a JOIN retail_serial_units u ON u.company_id=a.company_id AND u.id=a.unit_id JOIN sale_lines l ON l.company_id=a.company_id AND l.sale_id=a.sale_id AND l.product_id=u.product_id WHERE a.company_id=NEW.company_id AND a.sale_id=NEW.sale_id AND l.sku_snapshot=json_extract(i.value,'$.sku'))
 THEN json_extract(i.value,'$.quantity') ELSE 0 END)<>COALESCE(json_array_length(i.value,'$.serials'),0)
 OR EXISTS (SELECT 1 FROM json_each(i.value,'$.serials') x WHERE x.type<>'text' OR NOT EXISTS(
 SELECT 1 FROM retail_serial_allocations a JOIN retail_serial_units u ON u.company_id=a.company_id AND u.id=a.unit_id JOIN sale_lines l ON l.company_id=a.company_id AND l.sale_id=a.sale_id AND l.product_id=u.product_id
 WHERE a.company_id=NEW.company_id AND a.sale_id=NEW.sale_id AND u.serial=x.value AND l.sku_snapshot=json_extract(i.value,'$.sku') AND NOT EXISTS(SELECT 1 FROM retail_pickup_serials ps WHERE ps.company_id=a.company_id AND ps.allocation_id=a.id)))
)
BEGIN SELECT RAISE(ABORT,'PICKUP_SERIAL_NOT_ALLOCATED_OR_ALREADY_COLLECTED'); END;
CREATE TRIGGER retail_pickup_serial_insert AFTER INSERT ON retail_pickup_events
BEGIN
 INSERT INTO retail_pickup_serials(company_id,event_id,allocation_id)
 SELECT NEW.company_id,NEW.id,a.id FROM json_each(NEW.items_json) i,json_each(i.value,'$.serials') x
 JOIN retail_serial_units u ON u.company_id=NEW.company_id AND u.serial=x.value
 JOIN retail_serial_allocations a ON a.company_id=u.company_id AND a.unit_id=u.id AND a.sale_id=NEW.sale_id;
END;
CREATE TRIGGER retail_serial_units_no_update BEFORE UPDATE ON retail_serial_units BEGIN SELECT RAISE(ABORT,'RETAIL_UNIT_HISTORY_APPEND_ONLY'); END;
CREATE TRIGGER retail_serial_units_no_delete BEFORE DELETE ON retail_serial_units BEGIN SELECT RAISE(ABORT,'RETAIL_UNIT_HISTORY_APPEND_ONLY'); END;
CREATE TRIGGER retail_serial_allocations_no_update BEFORE UPDATE ON retail_serial_allocations BEGIN SELECT RAISE(ABORT,'RETAIL_UNIT_HISTORY_APPEND_ONLY'); END;
CREATE TRIGGER retail_serial_allocations_no_delete BEFORE DELETE ON retail_serial_allocations BEGIN SELECT RAISE(ABORT,'RETAIL_UNIT_HISTORY_APPEND_ONLY'); END;
CREATE TRIGGER retail_pickup_events_no_update BEFORE UPDATE ON retail_pickup_events BEGIN SELECT RAISE(ABORT,'RETAIL_UNIT_HISTORY_APPEND_ONLY'); END;
CREATE TRIGGER retail_pickup_events_no_delete BEFORE DELETE ON retail_pickup_events BEGIN SELECT RAISE(ABORT,'RETAIL_UNIT_HISTORY_APPEND_ONLY'); END;
CREATE TRIGGER retail_pickup_serials_no_update BEFORE UPDATE ON retail_pickup_serials BEGIN SELECT RAISE(ABORT,'RETAIL_UNIT_HISTORY_APPEND_ONLY'); END;
CREATE TRIGGER retail_pickup_serials_no_delete BEFORE DELETE ON retail_pickup_serials BEGIN SELECT RAISE(ABORT,'RETAIL_UNIT_HISTORY_APPEND_ONLY'); END;


CREATE TRIGGER retail_pickup_serial_link_guard BEFORE INSERT ON retail_pickup_serials
WHEN NOT EXISTS(
 SELECT 1 FROM retail_pickup_events e JOIN retail_serial_allocations a ON a.company_id=e.company_id AND a.sale_id=e.sale_id AND a.id=NEW.allocation_id
 JOIN retail_serial_units u ON u.company_id=a.company_id AND u.id=a.unit_id
 JOIN sale_lines l ON l.company_id=a.company_id AND l.sale_id=a.sale_id AND l.product_id=u.product_id
 JOIN json_each(e.items_json) i ON json_extract(i.value,'$.sku')=l.sku_snapshot
 JOIN json_each(i.value,'$.serials') x ON x.value=u.serial
 WHERE e.company_id=NEW.company_id AND e.id=NEW.event_id
)
BEGIN SELECT RAISE(ABORT,'PICKUP_SERIAL_EVENT_MISMATCH'); END;

-- Checksum covers the DDL above and excludes this migration-ledger insert.
INSERT INTO opoint_schema_migrations (version,checksum_sha256,applied_at) VALUES ('0019_retail_pickups_and_serial_units','f3b2dc17c0e190066b38b507c936297c11b0ea26bb3ef05dfa8c44781ea2c018',CURRENT_TIMESTAMP);
