"""Verify recovered 0016/0017 against the genuine canonical schema, no live data."""
import hashlib
import pathlib
import re
import sqlite3

root = pathlib.Path(__file__).resolve().parents[1]
conn = sqlite3.connect(":memory:")
conn.executescript((root / "schema/bootstrap.sql").read_text())
for path in sorted((root / "schema/migrations").glob("*.sql")):
    sql = path.read_text()
    conn.executescript(sql)
    # 0011 pre-dates embedded ledger rows and is recorded by the portable bootstrap.
    if path.name.startswith("0011_"):
        checksum = hashlib.sha256(sql.encode()).hexdigest()
        assert checksum == "75025e09e9d950fd69d852cc97cecd1fb41e94c80f0c6a5d415eea7b5d12b123"
        conn.execute("INSERT INTO opoint_schema_migrations(version,checksum_sha256,applied_at) VALUES (?,?,CURRENT_TIMESTAMP)", (path.stem, checksum))
    if path.name.startswith(("0016_", "0017_")):
        ddl = sql.split("-- Checksum covers the DDL above and excludes this migration-ledger insert.")[0]
        checksum = hashlib.sha256(ddl.encode()).hexdigest()
        version = path.stem
        assert conn.execute("SELECT checksum_sha256 FROM opoint_schema_migrations WHERE version=?", (version,)).fetchone() == (checksum,)
        for kind, name in re.findall(r"CREATE (?:UNIQUE )?(TABLE|INDEX|TRIGGER) IF NOT EXISTS ([a-z0-9_]+)", sql):
            assert conn.execute("SELECT count(*) FROM sqlite_master WHERE type=? AND name=?", (kind.lower(), name)).fetchone() == (1,), name
assert conn.execute("SELECT count(*) FROM opoint_schema_migrations").fetchone() == (17,)
assert conn.execute("PRAGMA integrity_check").fetchone() == ("ok",)
assert conn.execute("PRAGMA foreign_key_check").fetchall() == []
for statement, message in [
    ("INSERT INTO customer_receipt_owners(company_id,receipt_id,identity_subject,assigned_by) VALUES ('invalid','invalid','subject','actor')", "AUTOMATIC_RECEIPT_REQUIRES_COMPLETED_RETAIL_SALE"),
    ("INSERT INTO cash_session_control_events(id,company_id,session_id,branch_id,from_status,to_status,expected_amount,counted_amount,actor_id,reason,request_id) VALUES ('test','invalid','invalid','invalid','OPEN','SUBMITTED',0,0,'actor','test reason','test')", "cash_control_transition_or_independent_reviewer_required"),
    ("INSERT INTO expense_review_events(id,company_id,expense_id,branch_id,decision,reviewed_by,reason,request_id) VALUES ('test','invalid','invalid','invalid','APPROVED','actor','test reason','test')", "expense_independent_review_required"),
]:
    try:
        conn.execute(statement)
    except sqlite3.IntegrityError as error:
        assert message in str(error), error
    else:
        raise AssertionError("Unapproved financial record accepted")
print("PASS: 17 migration checksums/objects, integrity and negative receipt/cash/expense controls.")
