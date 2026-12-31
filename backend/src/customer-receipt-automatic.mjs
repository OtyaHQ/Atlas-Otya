import { readJsonObject } from './http-input.mjs';

// A phone is routing input only: never a login, receipt code or public lookup.
const subjectPattern = /^[A-Za-z0-9._:-]{1,128}$/;
export function normalizeReceiptPhone(value) {
  if (typeof value !== 'string' || value.length > 32 || !/^\+?[0-9 -]+$/.test(value)) return null;
  const digits = value.replace(/[ -]/g, '');
  const normalized = /^0[0-9]{9}$/.test(digits) ? '+256' + digits.slice(1) : /^256[0-9]{9}$/.test(digits) ? '+' + digits : digits;
  return /^\+256[0-9]{9}$/.test(normalized) ? normalized : null;
}

export async function prepareReceiptRouting(env, phone) {
  if (!phone) return { fingerprint: null, token: '' };
  try {
    const raw = typeof env.CLIENT_RECEIPT_SERVICE_TOKEN === 'string' ? env.CLIENT_RECEIPT_SERVICE_TOKEN : await env.CLIENT_RECEIPT_SERVICE_TOKEN?.get?.();
    if (typeof raw !== 'string' || raw.length < 32 || raw.length > 512) return { fingerprint: 'receipt-requested-no-service', token: '' };
    // A domain-separated keyed digest prevents offline enumeration of phone numbers
    // from sale idempotency records. No raw phone or identity is persisted there.
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(raw), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const digest = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(JSON.stringify(['atlas-receipt-routing-v1', phone])));
    return { fingerprint: Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join(''), token: raw };
  } catch { return { fingerprint: 'receipt-requested-no-service', token: '' }; }
}

export async function resolveReceiptRecipient(request, env, identity, context, phone, routing) {
  if (!phone || env.CLIENT_AUTOMATIC_RECEIPTS_ENABLED !== 'true' || !routing.token ||
      identity?.emailVerified !== true || !subjectPattern.test(context.scopedBranchId ?? '') || !env.OID?.fetch || !env.DB) return null;
  try {
    const ready = await env.DB.prepare(`SELECT COUNT(*) AS n FROM sqlite_master WHERE
      (type='table' AND name='customer_receipt_owners') OR
      (type='trigger' AND name IN ('customer_receipt_owner_insert_guard','customer_receipt_owners_immutable','customer_receipt_owners_retained'))`).first();
    if (ready?.n !== 4) return null;
    const response = await env.OID.fetch(new Request('https://oid/internal/atlas/receipt-recipient', {
      method: 'POST', headers: { authorization: request.headers.get('authorization') || '',
        'content-type': 'application/json', accept: 'application/json', 'x-otya-service': 'atlas-receipts',
        'x-otya-service-token': routing.token },
      body: JSON.stringify({ phone_number: phone, branch_id: context.scopedBranchId }), signal: AbortSignal.timeout(4000),
      redirect: 'error',
    }));
    if (!response.ok || !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') || '')) {
      void response.body?.cancel().catch(() => {});
      return null;
    }
    const parsed = await readJsonObject(response, 2048);
    const proof = parsed.value;
    return proof?.ok === true && typeof proof.recipient_subject === 'string' && subjectPattern.test(proof.recipient_subject) ? proof.recipient_subject : null;
  } catch { return null; }
}

// Must be added after issuance inside the sale, stock and journal D1 batch.
export function receiptOwnerStatement(db, {companyId, receiptId, subject, actorId}) {
  return db.prepare(`INSERT INTO customer_receipt_owners(company_id,receipt_id,identity_subject,assigned_by)
    VALUES (?1,?2,?3,?4)`).bind(companyId,receiptId,subject,actorId);
}
