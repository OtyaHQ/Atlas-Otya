-- Retail stock transfer records and physical return intake. No refunds or
-- automatic restock are implied by intake; these require an inspection workflow.
CREATE TABLE retail_stock_transfers (
 id TEXT PRIMARY KEY, company_id TEXT NOT NULL, source_branch_id TEXT NOT NULL, destination_branch_id TEXT NOT NULL,
 source_location_id TEXT NOT NULL, destination_location_id TEXT NOT NULL, product_id TEXT NOT NULL,
 quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 100000), actor_id TEXT NOT NULL,
 reason TEXT NOT NULL CHECK(length(reason) BETWEEN 4 AND 240), idempotency_key TEXT NOT NULL,
 request_fingerprint TEXT NOT NULL, recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(company_id,source_branch_id) REFERENCES branches(company_id,id),
 FOREIGN KEY(company_id,destination_branch_id) REFERENCES branches(company_id,id),
 FOREIGN KEY(company_id,source_location_id) REFERENCES inventory_locations(company_id,id),
 FOREIGN KEY(company_id,destination_location_id) REFERENCES inventory_locations(company_id,id),
 FOREIGN KEY(company_id,product_id) REFERENCES products(company_id,id),
 UNIQUE(company_id,idempotency_key), UNIQUE(company_id,id),
 CHECK(source_location_id<>destination_location_id)
);
CREATE TRIGGER retail_transfer_scope_guard BEFORE INSERT ON retail_stock_transfers
WHEN NOT EXISTS(SELECT 1 FROM products p WHERE p.company_id=NEW.company_id AND p.id=NEW.product_id AND p.status='ACTIVE' AND p.track_stock=1)
 OR EXISTS(SELECT 1 FROM retail_serial_units u WHERE u.company_id=NEW.company_id AND u.product_id=NEW.product_id)
 OR NOT EXISTS(SELECT 1 FROM inventory_locations l JOIN branches b ON b.company_id=l.company_id AND b.id=l.branch_id WHERE l.company_id=NEW.company_id AND l.id=NEW.source_location_id AND l.branch_id=NEW.source_branch_id AND l.status='ACTIVE' AND b.status='ACTIVE')
 OR NOT EXISTS(SELECT 1 FROM inventory_locations l JOIN branches b ON b.company_id=l.company_id AND b.id=l.branch_id WHERE l.company_id=NEW.company_id AND l.id=NEW.destination_location_id AND l.branch_id=NEW.destination_branch_id AND l.status='ACTIVE' AND b.status='ACTIVE')
 OR NOT EXISTS(SELECT 1 FROM staff_memberships sm JOIN companies c ON c.id=sm.company_id WHERE sm.company_id=NEW.company_id AND sm.identity_subject=NEW.actor_id AND sm.status='ACTIVE' AND sm.role_key IN ('OWNER','ADMIN') AND c.status='ACTIVE')
BEGIN SELECT RAISE(ABORT,'TRANSFER_SCOPE_OR_SERIAL_REVIEW_REQUIRED'); END;
CREATE TRIGGER retail_transfer_stock_guard BEFORE INSERT ON stock_movements
WHEN NEW.reference_type='RETAIL_TRANSFER' AND NOT EXISTS(
 SELECT 1 FROM retail_stock_transfers t WHERE t.company_id=NEW.company_id AND t.id=NEW.reference_id AND t.product_id=NEW.product_id AND t.actor_id=NEW.actor_id
 AND ((NEW.movement_type='TRANSFER_OUT' AND NEW.location_id=t.source_location_id AND NEW.quantity_delta=-t.quantity)
 OR (NEW.movement_type='TRANSFER_IN' AND NEW.location_id=t.destination_location_id AND NEW.quantity_delta=t.quantity))
 AND NOT EXISTS(SELECT 1 FROM stock_movements x WHERE x.company_id=t.company_id AND x.reference_type='RETAIL_TRANSFER' AND x.reference_id=t.id AND x.movement_type=NEW.movement_type)
)
BEGIN SELECT RAISE(ABORT,'TRANSFER_MOVEMENT_MISMATCH'); END;
CREATE TABLE retail_return_events (
 id TEXT PRIMARY KEY, company_id TEXT NOT NULL, branch_id TEXT NOT NULL, sale_id TEXT NOT NULL, actor_id TEXT NOT NULL,
 idempotency_key TEXT NOT NULL, request_fingerprint TEXT NOT NULL,
 reason TEXT NOT NULL CHECK(reason IN ('DEFECTIVE','WRONG_ITEM','CUSTOMER_REQUEST','WARRANTY_REVIEW','OTHER')),
 items_json TEXT NOT NULL CHECK(json_valid(items_json) AND json_type(items_json)='array' AND json_array_length(items_json) BETWEEN 1 AND 40),
 recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(company_id,branch_id) REFERENCES branches(company_id,id),
 FOREIGN KEY(company_id,sale_id) REFERENCES sales(company_id,id),
 UNIQUE(company_id,branch_id,idempotency_key), UNIQUE(company_id,id)
);
CREATE INDEX idx_retail_return_sale ON retail_return_events(company_id,sale_id);
CREATE TABLE retail_return_serials (
 company_id TEXT NOT NULL, event_id TEXT NOT NULL, allocation_id TEXT NOT NULL,
 FOREIGN KEY(company_id,event_id) REFERENCES retail_return_events(company_id,id),
 FOREIGN KEY(company_id,allocation_id) REFERENCES retail_serial_allocations(company_id,id),
 PRIMARY KEY(company_id,allocation_id)
);
CREATE TRIGGER retail_return_scope_guard BEFORE INSERT ON retail_return_events
WHEN NOT EXISTS(SELECT 1 FROM sales s WHERE s.company_id=NEW.company_id AND s.id=NEW.sale_id AND s.branch_id=NEW.branch_id AND s.status IN ('COMPLETED','PARTIALLY_REFUNDED','REFUNDED'))
BEGIN SELECT RAISE(ABORT,'RETURN_SALE_SCOPE_REQUIRED'); END;
CREATE TRIGGER retail_return_quantity_guard BEFORE INSERT ON retail_return_events
WHEN EXISTS(
 SELECT 1 FROM json_each(NEW.items_json) i WHERE i.type<>'object' OR json_type(i.value,'$.sku') IS NOT 'text'
 OR json_type(i.value,'$.quantity') IS NOT 'integer' OR json_extract(i.value,'$.quantity')<=0
 OR json_extract(i.value,'$.quantity')+COALESCE((SELECT SUM(json_extract(x.value,'$.quantity')) FROM retail_return_events e,json_each(e.items_json) x WHERE e.company_id=NEW.company_id AND e.sale_id=NEW.sale_id AND json_extract(x.value,'$.sku')=json_extract(i.value,'$.sku')),0)
 > CASE WHEN EXISTS(SELECT 1 FROM retail_handover_events h WHERE h.company_id=NEW.company_id AND h.sale_id=NEW.sale_id)
   THEN COALESCE((SELECT SUM(l.quantity) FROM sale_lines l WHERE l.company_id=NEW.company_id AND l.sale_id=NEW.sale_id AND l.sku_snapshot=json_extract(i.value,'$.sku')),0)
   ELSE COALESCE((SELECT SUM(json_extract(x.value,'$.quantity')) FROM retail_pickup_events p,json_each(p.items_json) x WHERE p.company_id=NEW.company_id AND p.sale_id=NEW.sale_id AND json_extract(x.value,'$.sku')=json_extract(i.value,'$.sku')),0) END
) OR EXISTS(SELECT 1 FROM json_each(NEW.items_json) i GROUP BY json_extract(i.value,'$.sku') HAVING COUNT(*)<>1)
BEGIN SELECT RAISE(ABORT,'RETURN_EXCEEDS_COLLECTED_QUANTITY'); END;
CREATE TRIGGER retail_return_serial_guard BEFORE INSERT ON retail_return_events
WHEN EXISTS(
 SELECT 1 FROM json_each(NEW.items_json) i
 WHERE (CASE WHEN EXISTS(SELECT 1 FROM retail_serial_allocations a JOIN retail_serial_units u ON u.company_id=a.company_id AND u.id=a.unit_id JOIN sale_lines l ON l.company_id=a.company_id AND l.sale_id=a.sale_id AND l.product_id=u.product_id WHERE a.company_id=NEW.company_id AND a.sale_id=NEW.sale_id AND l.sku_snapshot=json_extract(i.value,'$.sku'))
 THEN json_extract(i.value,'$.quantity') ELSE 0 END)<>COALESCE(json_array_length(i.value,'$.serials'),0)
 OR EXISTS(SELECT 1 FROM json_each(i.value,'$.serials') x WHERE x.type<>'text' OR NOT EXISTS(
 SELECT 1 FROM retail_serial_allocations a JOIN retail_serial_units u ON u.company_id=a.company_id AND u.id=a.unit_id JOIN sale_lines l ON l.company_id=a.company_id AND l.sale_id=a.sale_id AND l.product_id=u.product_id JOIN retail_pickup_serials ps ON ps.company_id=a.company_id AND ps.allocation_id=a.id
 WHERE a.company_id=NEW.company_id AND a.sale_id=NEW.sale_id AND u.serial=x.value AND l.sku_snapshot=json_extract(i.value,'$.sku') AND NOT EXISTS(SELECT 1 FROM retail_return_serials rs WHERE rs.company_id=a.company_id AND rs.allocation_id=a.id)))
)
BEGIN SELECT RAISE(ABORT,'RETURN_SERIAL_NOT_COLLECTED_OR_ALREADY_RETURNED'); END;
CREATE TRIGGER retail_return_serial_insert AFTER INSERT ON retail_return_events
BEGIN
 INSERT INTO retail_return_serials(company_id,event_id,allocation_id)
 SELECT NEW.company_id,NEW.id,a.id FROM json_each(NEW.items_json) i,json_each(i.value,'$.serials') x
 JOIN retail_serial_units u ON u.company_id=NEW.company_id AND u.serial=x.value
 JOIN retail_serial_allocations a ON a.company_id=u.company_id AND a.unit_id=u.id AND a.sale_id=NEW.sale_id;
END;
CREATE TRIGGER retail_return_serial_link_guard BEFORE INSERT ON retail_return_serials
WHEN NOT EXISTS(SELECT 1 FROM retail_return_events e JOIN retail_serial_allocations a ON a.company_id=e.company_id AND a.sale_id=e.sale_id AND a.id=NEW.allocation_id
 JOIN retail_serial_units u ON u.company_id=a.company_id AND u.id=a.unit_id
 JOIN sale_lines l ON l.company_id=a.company_id AND l.sale_id=a.sale_id AND l.product_id=u.product_id
 JOIN json_each(e.items_json) i ON json_extract(i.value,'$.sku')=l.sku_snapshot JOIN json_each(i.value,'$.serials') x ON x.value=u.serial
 WHERE e.company_id=NEW.company_id AND e.id=NEW.event_id)
BEGIN SELECT RAISE(ABORT,'RETURN_SERIAL_EVENT_MISMATCH'); END;
CREATE TRIGGER retail_stock_transfers_no_update BEFORE UPDATE ON retail_stock_transfers BEGIN SELECT RAISE(ABORT,'RETAIL_RETURN_TRANSFER_HISTORY_APPEND_ONLY'); END;
CREATE TRIGGER retail_stock_transfers_no_delete BEFORE DELETE ON retail_stock_transfers BEGIN SELECT RAISE(ABORT,'RETAIL_RETURN_TRANSFER_HISTORY_APPEND_ONLY'); END;
CREATE TRIGGER retail_return_events_no_update BEFORE UPDATE ON retail_return_events BEGIN SELECT RAISE(ABORT,'RETAIL_RETURN_TRANSFER_HISTORY_APPEND_ONLY'); END;
CREATE TRIGGER retail_return_events_no_delete BEFORE DELETE ON retail_return_events BEGIN SELECT RAISE(ABORT,'RETAIL_RETURN_TRANSFER_HISTORY_APPEND_ONLY'); END;
CREATE TRIGGER retail_return_serials_no_update BEFORE UPDATE ON retail_return_serials BEGIN SELECT RAISE(ABORT,'RETAIL_RETURN_TRANSFER_HISTORY_APPEND_ONLY'); END;
CREATE TRIGGER retail_return_serials_no_delete BEFORE DELETE ON retail_return_serials BEGIN SELECT RAISE(ABORT,'RETAIL_RETURN_TRANSFER_HISTORY_APPEND_ONLY'); END;

DROP TRIGGER retail_serial_registration_guard;
CREATE TRIGGER retail_serial_registration_guard BEFORE INSERT ON retail_serial_units
WHEN NOT EXISTS (SELECT 1 FROM products p WHERE p.company_id=NEW.company_id AND p.id=NEW.product_id AND p.track_stock=1 AND p.status='ACTIVE')
 OR (SELECT COUNT(*) FROM retail_serial_units u WHERE u.company_id=NEW.company_id AND u.branch_id=NEW.branch_id AND u.product_id=NEW.product_id AND NOT EXISTS(SELECT 1 FROM retail_serial_allocations a WHERE a.company_id=u.company_id AND a.unit_id=u.id))
 >= COALESCE((SELECT SUM(m.quantity_delta) FROM stock_movements m JOIN inventory_locations l ON l.company_id=m.company_id AND l.id=m.location_id WHERE m.company_id=NEW.company_id AND m.product_id=NEW.product_id AND l.branch_id=NEW.branch_id AND l.code IN ('MAIN','BR-'||(SELECT b.branch_code FROM branches b WHERE b.company_id=l.company_id AND b.id=l.branch_id)||'-MAIN') AND l.status='ACTIVE'),0)
BEGIN SELECT RAISE(ABORT,'SERIAL_REQUIRES_AVAILABLE_STOCK'); END;


CREATE TRIGGER retail_transfer_movement_no_update BEFORE UPDATE ON stock_movements WHEN OLD.reference_type='RETAIL_TRANSFER' OR NEW.reference_type='RETAIL_TRANSFER' BEGIN SELECT RAISE(ABORT,'TRANSFER_MOVEMENTS_APPEND_ONLY'); END;
CREATE TRIGGER retail_transfer_movement_no_delete BEFORE DELETE ON stock_movements WHEN OLD.reference_type='RETAIL_TRANSFER' BEGIN SELECT RAISE(ABORT,'TRANSFER_MOVEMENTS_APPEND_ONLY'); END;

-- Checksum covers the DDL above and excludes this migration-ledger insert.
INSERT INTO opoint_schema_migrations(version,checksum_sha256,applied_at) VALUES ('0020_retail_returns_transfers','3042ba0d3fadbdfe872e4e6d51e49d687005344324642a6fee62a12ed8e2b091',CURRENT_TIMESTAMP);
