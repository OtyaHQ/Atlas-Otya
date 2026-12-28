from __future__ import annotations

import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from capabilities import capabilities_payload
from health import (
    MIGRATIONS_SQL,
    OBJECTS_SQL,
    REQUIRED_GUARDS,
    REQUIRED_INDEXES,
    REQUIRED_MIGRATIONS,
    REQUIRED_TABLES,
    check_schema_readiness,
)


class _Statement:
    def __init__(self, rows):
        self._rows = rows

    async def all(self):
        return SimpleNamespace(results=self._rows)


class _FakeD1:
    def __init__(self, objects, migrations, *, fail=False):
        self.objects = objects
        self.migrations = migrations
        self.fail = fail

    def prepare(self, sql):
        if self.fail:
            raise RuntimeError("synthetic database failure")
        if sql == OBJECTS_SQL:
            return _Statement(self.objects)
        if sql == MIGRATIONS_SQL:
            return _Statement(self.migrations)
        raise AssertionError(f"Unexpected SQL: {sql}")


def ready_database():
    names = list(dict.fromkeys([*REQUIRED_TABLES, *REQUIRED_GUARDS, *REQUIRED_INDEXES]))
    objects = [SimpleNamespace(name=name) for name in names]
    migrations = [
        SimpleNamespace(version=version) for version in REQUIRED_MIGRATIONS
    ]
    return _FakeD1(objects, migrations)


class OpointPythonHealthContractTests(unittest.IsolatedAsyncioTestCase):
    async def test_health_matches_existing_ready_contract(self):
        status, payload = await check_schema_readiness(ready_database(), "req-123")
        self.assertEqual(status, 200)
        self.assertEqual(
            payload,
            {
                "service": "Opoint",
                "status": "ready",
                "schemaReady": True,
                "requestId": "req-123",
            },
        )

    async def test_missing_guard_fails_closed(self):
        db = ready_database()
        db.objects = [
            row for row in db.objects if row.name != REQUIRED_GUARDS[0]
        ]
        status, payload = await check_schema_readiness(db, "req-456")
        self.assertEqual(status, 503)
        self.assertEqual(payload["status"], "schema_not_ready")
        self.assertFalse(payload["schemaReady"])

    async def test_missing_required_index_fails_closed(self):
        db = ready_database()
        db.objects = [row for row in db.objects if row.name != REQUIRED_INDEXES[0]]
        status, payload = await check_schema_readiness(db, "req-index")
        self.assertEqual(status, 503)
        self.assertEqual(payload["status"], "schema_not_ready")
        self.assertFalse(payload["schemaReady"])

    async def test_missing_migration_fails_closed(self):
        db = ready_database()
        db.migrations = [
            row for row in db.migrations
            if row.version != REQUIRED_MIGRATIONS[-1]
        ]
        status, payload = await check_schema_readiness(db, "req-789")
        self.assertEqual(status, 503)
        self.assertEqual(payload["status"], "schema_not_ready")

    async def test_database_errors_return_unavailable(self):
        status, payload = await check_schema_readiness(
            _FakeD1([], [], fail=True), "req-db"
        )
        self.assertEqual(status, 503)
        self.assertEqual(payload["status"], "database_unavailable")
        self.assertNotIn("traceback", str(payload).lower())

    def test_capabilities_keep_financial_execution_disabled(self):
        payload = capabilities_payload("req-cap")
        self.assertEqual(payload["requestId"], "req-cap")
        for flag in (
            "paymentsEnabled",
            "providerExecutionEnabled",
            "aiAssistantEnabled",
            "agencyOperationsEnabled",
            "billPaymentsEnabled",
            "airtimeAndDataEnabled",
            "efrisSubmissionEnabled",
        ):
            self.assertIs(payload[flag], False)
        self.assertIs(payload["salesPostingEnabled"], True)
        self.assertIs(payload["journalPostingEnabled"], True)
        self.assertIs(payload["cashMovementEnabled"], True)
        self.assertEqual(payload["displayName"], "Atlas")
        self.assertEqual(payload["retailCollectionMode"], "MERCHANT_ONLY")
        self.assertEqual(payload["agencyExecutionMode"], "EXTERNAL_CHANNELS_ONLY")
        self.assertEqual(payload["billExecutionMode"], "EXTERNAL_CHANNELS_ONLY")
        self.assertIs(payload["agencyRecordingEnabled"], False)
        self.assertIs(payload["walletEnabled"], False)
        self.assertEqual(payload["aiService"], "O")


if __name__ == "__main__":
    unittest.main()
