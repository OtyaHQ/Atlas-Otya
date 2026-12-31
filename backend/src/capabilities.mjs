// Product capabilities are not equivalent to financial authorization.
// Retain the legacy product field for existing API consumers.
export function atlasCapabilities(env = {}, requestId) {
  return {
    product: "Opoint",
    displayName: "Atlas",
    paymentsEnabled: false,
    providerExecutionEnabled: false,
    aiAssistantEnabled: false,
    phoneVerificationEnabled: env.PHONE_VERIFICATION_ENABLED === "true",
    salesPostingEnabled: true,
    reviewedCashCheckout: true,
    guestReceiptSms: env.GUEST_RECEIPT_LINKS_ENABLED === "true" && env.GUEST_RECEIPT_SMS_ENABLED === "true" && !!env.OID?.fetch && !!env.ATLAS_GUEST_NOTICE_SERVICE_TOKEN,
    automaticCustomerReceipts: env.CLIENT_AUTOMATIC_RECEIPTS_ENABLED === "true",
    journalPostingEnabled: true,
    cashMovementEnabled: true,
    openingStockEnabled: true,
    agencyOperationsEnabled: false,
    billPaymentsEnabled: false,
    airtimeAndDataEnabled: false,
    efrisSubmissionEnabled: false,
    retailCollectionMode: "MERCHANT_ONLY",
    agencyExecutionMode: "EXTERNAL_CHANNELS_ONLY",
    agencyRecordReadEnabled: true,
    agencyRecordingEnabled: env.AGENCY_RECORDING_ENABLED === "true",
    billExecutionMode: "EXTERNAL_CHANNELS_ONLY",
    walletEnabled: false,
    aiService: "O",
    notice: "Retail merchant collections require verified activation. Agent SIM, phone and authorized portal transactions occur outside Atlas; records and reconciliation are separate. O is shared internal intelligence, not a payment authority.",
    requestId,
  };
}
