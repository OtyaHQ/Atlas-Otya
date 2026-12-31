-- Append-only maker/checker events apply cash transitions and expense reviews atomically.
-- Existing data is untouched. Older code remains compatible during schema-first deploy.
CREATE TABLE IF NOT EXISTS cash_session_control_events (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  from_status TEXT NOT NULL CHECK(from_status IN ('OPEN','SUBMITTED','DISPUTED')),
  to_status TEXT NOT NULL CHECK(to_status IN ('SUBMITTED','CLOSED','DISPUTED')),
  expected_amount INTEGER NOT NULL CHECK(expected_amount>=0),
  counted_amount INTEGER NOT NULL CHECK(counted_amount>=0),
  actor_id TEXT NOT NULL,
  reason TEXT NOT NULL CHECK(length(reason) BETWEEN 4 AND 240),
  request_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(company_id,session_id) REFERENCES cash_sessions(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,branch_id) REFERENCES branches(company_id,id) ON DELETE RESTRICT,
  UNIQUE(company_id,session_id,from_status)
);
CREATE TRIGGER IF NOT EXISTS cash_session_control_insert_guard
BEFORE INSERT ON cash_session_control_events BEGIN
 SELECT CASE WHEN NOT EXISTS(
 SELECT 1 FROM cash_sessions s JOIN cash_accounts a ON a.company_id=s.company_id AND a.id=s.cash_account_id
 JOIN branches b ON b.company_id=s.company_id AND b.id=s.branch_id
 JOIN companies c ON c.id=s.company_id
 JOIN staff_memberships m ON m.company_id=s.company_id AND m.identity_subject=NEW.actor_id
 WHERE s.company_id=NEW.company_id AND s.id=NEW.session_id AND s.branch_id=NEW.branch_id
 AND b.status='ACTIVE' AND c.status='ACTIVE' AND m.status='ACTIVE'
 AND (m.role_key IN ('OWNER','ADMIN') OR (
    (m.branch_id IS NULL OR m.branch_id=s.branch_id)
    AND EXISTS(SELECT 1 FROM staff_work_assignments w WHERE w.company_id=s.company_id AND w.staff_membership_id=m.id
         AND w.branch_id=s.branch_id AND w.work_area=a.work_area AND w.status='ACTIVE'
         AND ((NEW.from_status='OPEN' AND w.duty_role IN ('OPERATOR','SUPERVISOR','APPROVER')
               AND (m.role_key='MANAGER' OR (m.role_key='CASHIER' AND a.work_area='RETAIL') OR (m.role_key='AGENT' AND a.work_area='MOBILE_MONEY')))
          OR (NEW.from_status<>'OPEN' AND m.role_key='MANAGER' AND w.duty_role IN ('SUPERVISOR','APPROVER'))))))
 AND s.status=NEW.from_status AND s.expected_closing_amount=NEW.expected_amount
 AND ((NEW.from_status='OPEN' AND NEW.to_status='SUBMITTED'
       AND (s.opened_by=NEW.actor_id OR EXISTS(SELECT 1 FROM staff_memberships m WHERE m.company_id=s.company_id AND m.identity_subject=NEW.actor_id AND m.status='ACTIVE' AND m.role_key IN ('OWNER','ADMIN'))))
  OR (NEW.from_status IN ('SUBMITTED','DISPUTED') AND s.opened_by<>NEW.actor_id AND s.closed_by<>NEW.actor_id
      AND s.counted_closing_amount=NEW.counted_amount AND s.difference_amount=NEW.counted_amount-NEW.expected_amount
      AND ((NEW.from_status='SUBMITTED' AND (NEW.to_status='DISPUTED' OR (NEW.to_status='CLOSED' AND s.difference_amount=0)))
        OR (NEW.from_status='DISPUTED' AND NEW.to_status='CLOSED' AND EXISTS(SELECT 1 FROM staff_memberships m
            WHERE m.company_id=s.company_id AND m.identity_subject=NEW.actor_id AND m.status='ACTIVE' AND m.role_key IN ('OWNER','ADMIN'))))))
 ) THEN RAISE(ABORT,'cash_control_transition_or_independent_reviewer_required') END;
END;
CREATE TRIGGER IF NOT EXISTS cash_session_control_apply
AFTER INSERT ON cash_session_control_events BEGIN
 UPDATE cash_sessions SET status=NEW.to_status,
 counted_closing_amount=NEW.counted_amount,difference_amount=NEW.counted_amount-NEW.expected_amount,
 closed_by=CASE WHEN NEW.to_status IN ('SUBMITTED','CLOSED') THEN NEW.actor_id ELSE closed_by END,
 closed_at=CASE WHEN NEW.to_status='CLOSED' THEN CURRENT_TIMESTAMP ELSE closed_at END
 WHERE company_id=NEW.company_id AND id=NEW.session_id AND status=NEW.from_status;
 INSERT INTO audit_events(id,company_id,actor_id,action,entity_type,entity_id,reason,request_id,before_state_json,after_state_json)
 VALUES(NEW.id,NEW.company_id,NEW.actor_id,'CASH_SESSION_'||NEW.to_status,'CASH_SESSION',NEW.session_id,NEW.reason,NEW.request_id,
 json_object('status',NEW.from_status),json_object('status',NEW.to_status,'expectedClosingAmount',NEW.expected_amount,'countedClosingAmount',NEW.counted_amount,'differenceAmount',NEW.counted_amount-NEW.expected_amount));
END;
CREATE TRIGGER IF NOT EXISTS cash_session_control_no_update BEFORE UPDATE ON cash_session_control_events
BEGIN SELECT RAISE(ABORT,'cash_control_event_immutable'); END;
CREATE TRIGGER IF NOT EXISTS cash_session_control_no_delete BEFORE DELETE ON cash_session_control_events
BEGIN SELECT RAISE(ABORT,'cash_control_event_retained'); END;

CREATE TABLE IF NOT EXISTS expense_review_events (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL,
  expense_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  decision TEXT NOT NULL CHECK(decision IN ('APPROVED','VOIDED')),
  reviewed_by TEXT NOT NULL,
  reason TEXT NOT NULL CHECK(length(reason) BETWEEN 4 AND 240),
  request_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(company_id,expense_id) REFERENCES business_expenses(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,branch_id) REFERENCES branches(company_id,id) ON DELETE RESTRICT,
  UNIQUE(company_id,expense_id)
);
CREATE TRIGGER IF NOT EXISTS expense_review_insert_guard BEFORE INSERT ON expense_review_events BEGIN
 SELECT CASE WHEN NOT EXISTS(
 SELECT 1 FROM business_expenses e JOIN branches b ON b.company_id=e.company_id AND b.id=e.branch_id
 JOIN companies c ON c.id=e.company_id
 JOIN staff_memberships m ON m.company_id=e.company_id AND m.identity_subject=NEW.reviewed_by
 WHERE e.company_id=NEW.company_id AND e.id=NEW.expense_id AND e.branch_id=NEW.branch_id
 AND e.status='RECORDED' AND e.payment_intent_id IS NULL AND e.recorded_by<>NEW.reviewed_by
 AND b.status='ACTIVE' AND c.status='ACTIVE' AND m.status='ACTIVE' AND m.role_key IN ('OWNER','ADMIN')
 ) THEN RAISE(ABORT,'expense_independent_review_required') END;
END;
CREATE TRIGGER IF NOT EXISTS expense_review_apply AFTER INSERT ON expense_review_events BEGIN
 UPDATE business_expenses SET status=NEW.decision,approved_by=CASE WHEN NEW.decision='APPROVED' THEN NEW.reviewed_by ELSE NULL END
 WHERE company_id=NEW.company_id AND id=NEW.expense_id AND status='RECORDED';
 INSERT INTO audit_events(id,company_id,actor_id,action,entity_type,entity_id,reason,request_id,before_state_json,after_state_json)
 VALUES(NEW.id,NEW.company_id,NEW.reviewed_by,'EXPENSE_'||NEW.decision,'BUSINESS_EXPENSE',NEW.expense_id,NEW.reason,NEW.request_id,
 json_object('status','RECORDED'),json_object('status',NEW.decision));
END;
CREATE TRIGGER IF NOT EXISTS expense_review_no_update BEFORE UPDATE ON expense_review_events
BEGIN SELECT RAISE(ABORT,'expense_review_immutable'); END;
CREATE TRIGGER IF NOT EXISTS expense_review_no_delete BEFORE DELETE ON expense_review_events
BEGIN SELECT RAISE(ABORT,'expense_review_retained'); END;
CREATE TRIGGER IF NOT EXISTS expense_reviewed_record_no_update BEFORE UPDATE ON business_expenses
WHEN EXISTS(SELECT 1 FROM expense_review_events r WHERE r.company_id=OLD.company_id AND r.expense_id=OLD.id)
AND NOT (OLD.status='RECORDED' AND NEW.status IN ('APPROVED','VOIDED')
  AND OLD.id=NEW.id AND OLD.company_id=NEW.company_id AND OLD.branch_id=NEW.branch_id
  AND OLD.expense_reference=NEW.expense_reference AND OLD.category_code=NEW.category_code
  AND OLD.description=NEW.description AND OLD.amount=NEW.amount AND OLD.currency=NEW.currency
  AND OLD.payment_intent_id IS NEW.payment_intent_id AND OLD.idempotency_key=NEW.idempotency_key
  AND OLD.recorded_by=NEW.recorded_by AND OLD.created_at=NEW.created_at
  AND EXISTS(SELECT 1 FROM expense_review_events r WHERE r.company_id=OLD.company_id AND r.expense_id=OLD.id AND r.decision=NEW.status AND
  ((NEW.status='APPROVED' AND NEW.approved_by=r.reviewed_by) OR (NEW.status='VOIDED' AND NEW.approved_by IS NULL))))
BEGIN SELECT RAISE(ABORT,'expense_reviewed_record_immutable'); END;

CREATE TRIGGER IF NOT EXISTS expense_record_authority_guard BEFORE INSERT ON business_expenses
WHEN substr(NEW.idempotency_key,1,8)='EXPENSE:'
BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM companies c JOIN branches b ON b.company_id=c.id
 JOIN staff_memberships m ON m.company_id=c.id AND m.identity_subject=NEW.recorded_by
 WHERE c.id=NEW.company_id AND c.status='ACTIVE' AND b.id=NEW.branch_id AND b.status='ACTIVE'
 AND m.status='ACTIVE' AND (m.role_key IN ('OWNER','ADMIN') OR (m.role_key='ACCOUNTANT' AND (m.branch_id IS NULL OR m.branch_id=b.id)))
 AND NEW.status='RECORDED' AND NEW.approved_by IS NULL AND NEW.payment_intent_id IS NULL)
 THEN RAISE(ABORT,'expense_record_authority_required') END;
END;
CREATE UNIQUE INDEX IF NOT EXISTS stock_transfer_one_movement_per_side
 ON stock_movements(company_id,reference_id,movement_type) WHERE reference_type='STOCK_TRANSFER';
CREATE TRIGGER IF NOT EXISTS stock_transfer_movement_guard BEFORE INSERT ON stock_movements
WHEN NEW.reference_type='STOCK_TRANSFER'
BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM products p JOIN inventory_locations l ON l.company_id=p.company_id
 JOIN branches b ON b.company_id=l.company_id AND b.id=l.branch_id
 JOIN companies c ON c.id=p.company_id
 JOIN staff_memberships m ON m.company_id=p.company_id AND m.identity_subject=NEW.actor_id
 WHERE p.company_id=NEW.company_id AND p.id=NEW.product_id AND p.status='ACTIVE' AND p.track_stock=1
 AND l.id=NEW.location_id AND l.status='ACTIVE' AND b.status='ACTIVE' AND c.status='ACTIVE'
 AND m.status='ACTIVE' AND m.role_key IN ('OWNER','ADMIN') AND NEW.reference_id IS NOT NULL
 AND ((NEW.movement_type='TRANSFER_OUT' AND NEW.quantity_delta<0) OR
 (NEW.movement_type='TRANSFER_IN' AND NEW.quantity_delta>0 AND EXISTS(SELECT 1 FROM stock_movements s
 WHERE s.company_id=NEW.company_id AND s.reference_type='STOCK_TRANSFER' AND s.reference_id=NEW.reference_id
 AND s.movement_type='TRANSFER_OUT' AND s.product_id=NEW.product_id AND s.actor_id=NEW.actor_id
 AND s.location_id<>NEW.location_id AND s.quantity_delta=-NEW.quantity_delta AND s.unit_cost_amount IS NEW.unit_cost_amount))))
 THEN RAISE(ABORT,'stock_transfer_authority_or_pair_required') END;
END;

-- Checksum covers the DDL above and excludes this migration-ledger insert.
INSERT INTO opoint_schema_migrations (version, checksum_sha256, applied_at)
VALUES ('0017_operations_control_events', '9130ec29354c3dbd61df07b14b107c186e40080c1086b77a8323529e3f51535a', CURRENT_TIMESTAMP);
