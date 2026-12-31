from __future__ import annotations

from typing import Any

REQUIRED_TABLES = ["customer_receipt_owners","cash_session_control_events","expense_review_events","companies","branches","staff_memberships","company_creation_requests","idempotency_records","inventory_locations","ledger_accounts","cash_accounts","products","product_categories","customers","suppliers","stock_movements","sales","sale_lines","sale_payments","cash_sessions","purchase_orders","purchase_order_lines","business_expenses","reconciliation_sessions","reconciliation_items","journal_entries","journal_lines","payment_intents","payment_attempts","payment_reversals","agency_operations","biller_catalog","opoint_schema_migrations","audit_events","integration_status","staff_work_assignments","staff_work_assignment_events","staff_invitations","staff_invitation_events","staff_membership_events","stored_files","departments","job_positions","employee_profiles","employee_assignments","employee_permission_grants","employee_documents","company_assets","company_sim_details","asset_assignments","provider_relationships","provider_outlet_accounts","provider_operator_profiles","provider_balance_observations","capture_records","capture_extractions","provider_statement_imports","provider_transaction_records","provider_statement_rows","provider_message_captures","issued_receipts","receipt_events"]
REQUIRED_INDEXES = ["idx_customer_receipt_owner_subject","stock_transfer_one_movement_per_side","idx_reconciliation_company_branch_type_date_without_provider"]
REQUIRED_GUARDS = ["customer_receipt_owner_insert_guard","customer_receipt_owners_immutable","customer_receipt_owners_retained","cash_session_control_insert_guard","cash_session_control_apply","cash_session_control_no_update","cash_session_control_no_delete","expense_review_insert_guard","expense_review_apply","expense_review_no_update","expense_review_no_delete","expense_reviewed_record_no_update","expense_record_authority_guard","stock_transfer_movement_guard","companies_single_company_guard","branches_one_active_primary_per_company","branch_primary_status_guard","journal_entry_branch_company_insert","journal_entry_branch_company_update","journal_entry_branch_delete_guard","journal_entry_branch_identity_update_guard","trg_journal_post_balance_guard","trg_journal_entry_update_posted_guard","trg_journal_entry_delete_posted_guard","trg_stock_movement_balance_guard","staff_work_assignment_events_no_update","staff_work_assignment_events_no_delete","provider_transaction_records_guard","provider_balance_observations_no_update","provider_balance_observations_no_delete","provider_transaction_records_no_update","provider_transaction_records_no_delete","provider_outlet_account_active_guard","issued_receipts_source_guard","issued_receipts_no_delete","issued_receipt_events_no_update","issued_receipt_events_no_delete","provider_operator_account_relationship_guard","company_sim_asset_type_guard","issued_receipts_void_only","issued_receipts_record_issue","issued_receipts_record_void","provider_message_captures_no_delete","provider_message_captures_review_only","provider_operator_active_insert_guard","provider_operator_active_update_guard","employee_provider_grant_active_insert_guard","employee_provider_grant_active_update_guard","mobile_money_assignment_deactivation_revokes_provider_access","staff_work_assignment_revoked_terminal","staff_invitations_terminal_status_guard","staff_invitations_core_fields_immutable","staff_invitations_delivery_transition_guard","staff_invitations_acceptance_guard","staff_invitation_events_no_update","staff_invitation_events_no_delete","staff_memberships_owner_status_guard","staff_memberships_role_transfer_guard","staff_memberships_revoked_terminal","staff_memberships_no_delete","staff_membership_status_cascade_work_assignments","staff_membership_events_no_update","staff_membership_events_no_delete","sale_requires_open_retail_cash_session","cash_session_status_transition_guard","cash_session_close_metadata_guard","cash_provider_float_insert_guard","cash_provider_float_update_guard","provider_outlet_float_account_guard","provider_outlet_float_account_update_guard","agency_operation_manual_operator_guard","agency_operation_cash_session_balance","provider_float_nonnegative_balance_guard"]
REQUIRED_MIGRATIONS = [
    "0001_opoint_core",
    "0002_operational_hardening",
    "0003_financial_integrity_guards",
    "0004_staff_work_assignments",
    "0005_enterprise_automation",
    "0006_message_capture_and_receipts",
    "0007_provider_operator_access",
    "0008_staff_invitations",
    "0009_cash_session_lifecycle",
    "0010_provider_float_integrity",
    "0011_single_company_guard",
    "0012_branch_operations_metadata",
    "0013_company_governance_compliance",
    "0014_journal_branch_scope",
    "0015_reconciliation_null_provider_scope",
    "0016_customer_receipt_owners",
    "0017_operations_control_events",
]

OBJECTS_SQL = (
    "SELECT name, type FROM sqlite_master "
    "WHERE type IN ('table','index','trigger','view') "
    "AND name NOT LIKE 'sqlite_%'"
)
MIGRATIONS_SQL = (
    "SELECT version FROM opoint_schema_migrations ORDER BY version"
)


def _field(value: Any, name: str, default: Any = None) -> Any:
    """Read D1 fields from a Python mapping or a Cloudflare JS proxy."""
    try:
        return getattr(value, name)
    except (AttributeError, TypeError):
        try:
            return value[name]
        except (KeyError, TypeError, IndexError):
            return default


async def check_schema_readiness(db: Any, request_id: str) -> tuple[int, dict[str, Any]]:
    """Mirror the existing read-only OPoint GET /health contract."""
    try:
        objects_response = await db.prepare(OBJECTS_SQL).all()
        migrations_response = await db.prepare(MIGRATIONS_SQL).all()

        object_rows = _field(objects_response, "results", []) or []
        migration_rows = _field(migrations_response, "results", []) or []

        object_names = {_field(row, "name") for row in object_rows}
        migration_names = {_field(row, "version") for row in migration_rows}

        missing_tables = [name for name in REQUIRED_TABLES if name not in object_names]
        missing_guards = [name for name in REQUIRED_GUARDS if name not in object_names]
        missing_indexes = [name for name in REQUIRED_INDEXES if name not in object_names]
        missing_migrations = [
            name for name in REQUIRED_MIGRATIONS if name not in migration_names
        ]

        ready = not (missing_tables or missing_guards or missing_indexes or missing_migrations)
        return (
            200 if ready else 503,
            {
                "service": "Opoint",
                "status": "ready" if ready else "schema_not_ready",
                "schemaReady": ready,
                "requestId": request_id,
            },
        )
    except Exception:
        return (
            503,
            {
                "service": "Opoint",
                "status": "database_unavailable",
                "requestId": request_id,
            },
        )
