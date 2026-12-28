CAPABILITIES = {
    "product": "Opoint",
    "displayName": "Atlas",
    "paymentsEnabled": False,
    "providerExecutionEnabled": False,
    "aiAssistantEnabled": False,
    "salesPostingEnabled": True,
    "journalPostingEnabled": True,
    "cashMovementEnabled": True,
    "openingStockEnabled": True,
    "agencyOperationsEnabled": False,
    "billPaymentsEnabled": False,
    "airtimeAndDataEnabled": False,
    "efrisSubmissionEnabled": False,
    "retailCollectionMode": "MERCHANT_ONLY",
    "agencyExecutionMode": "EXTERNAL_CHANNELS_ONLY",
    "agencyRecordReadEnabled": True,
    "agencyRecordingEnabled": False,
    "billExecutionMode": "EXTERNAL_CHANNELS_ONLY",
    "walletEnabled": False,
    "aiService": "O",
    "notice": "Retail merchant collections require verified activation. Agent SIM, phone and authorized portal transactions occur outside Atlas; records and reconciliation are separate. O is shared internal intelligence, not a payment authority.",
}


def capabilities_payload(request_id: str) -> dict[str, object]:
    return {**CAPABILITIES, "requestId": request_id}
