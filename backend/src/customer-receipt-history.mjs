import { readJsonObject } from './http-input.mjs';

// A customer reads their own issued receipts, never a staff or wallet API.
const respond = (body, status = 200, requestId) => new Response(JSON.stringify(body), {
  status, headers: {'content-type':'application/json; charset=utf-8','cache-control':'private, no-store, max-age=0',
    'x-content-type-options':'nosniff','referrer-policy':'no-referrer','content-security-policy':"default-src 'none'; frame-ancestors 'none'",
    ...(requestId ? {'x-request-id': requestId} : {})}
});

export async function handleCustomerReceiptHistory(request, env, identity, requestId) {
  const unavailable = () => respond({error:'customer_receipts_unavailable'},503,requestId);
  if (request.method !== 'GET') return respond({error:'method_not_allowed'},405,requestId);
  const query = new URL(request.url).searchParams;
  const after = query.get('after');
  if ([...query.keys()].some(key => key !== 'after') || query.getAll('after').length > 1 ||
      (after !== null && !/^[A-Za-z0-9_-]{1,96}$/.test(after))) return respond({error:'invalid_request'},400,requestId);
  if (env.CLIENT_RECEIPT_HISTORY_ENABLED !== 'true') return unavailable();
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(identity?.userId ?? '') || identity.emailVerified !== true)
    return respond({error:'verification_required'},403,requestId);
  if (!env.OID?.fetch || !env.DB) return unavailable();
  try {
    const status = await env.OID.fetch(new Request('https://oid/auth/client/onboarding/status', {
      headers:{authorization:request.headers.get('authorization') || '',accept:'application/json'},
      signal:AbortSignal.timeout(8000), redirect:'error',
    }));
    if (!status.ok || !/^application\/json(?:\s*;|$)/i.test(status.headers.get('content-type') || '')) {
      void status.body?.cancel().catch(() => {});
      return unavailable();
    }
    const parsed = await readJsonObject(status,4096);
    if (parsed.error) return unavailable();
    const proof = parsed.value;
    if (proof?.ok !== true || proof.user_id !== identity.userId ||
        proof.ready !== true || proof.email_verified !== true || proof.phone_verified !== true)
      return respond({error:'verification_required'},403,requestId);
    // Never use a caller-selected company, branch, receipt or identity subject.
    const companies = (await env.DB.prepare('SELECT id,status FROM companies LIMIT 2').all()).results;
    if (companies?.length !== 1 || companies[0].status !== 'ACTIVE') return unavailable();
    const scope = `FROM customer_receipt_owners c
      JOIN issued_receipts r ON r.company_id=c.company_id AND r.id=c.receipt_id
      WHERE c.company_id=?1 AND c.identity_subject=?2 AND r.receipt_kind='RETAIL_SALE' AND r.source_type='SALE'`;
    // A cursor is only an anchor in the authenticated customer's own history.
    // Do not look up another customer's receipt or accept a caller-selected subject.
    let anchor = null;
    if (after !== null) {
      anchor = await env.DB.prepare(`SELECT r.issued_at AS issuedAt ${scope} AND r.id=?3`)
        .bind(companies[0].id, identity.userId, after).first();
      if (!anchor || typeof anchor.issuedAt !== 'string') return respond({error:'invalid_cursor'},400,requestId);
    }
    const statement = env.DB.prepare(`SELECT r.id AS cursorId,r.receipt_number AS receiptNumber,r.receipt_kind AS kind,
        r.total_amount AS totalAmount,r.currency,r.issued_at AS issuedAt,r.issue_status AS receiptStatus
      ${scope}
      ${anchor ? 'AND (r.issued_at < ?3 OR (r.issued_at = ?3 AND r.id < ?4))' : ''}
      ORDER BY r.issued_at DESC,r.id DESC LIMIT 101`);
    const rows = (await (anchor ? statement.bind(companies[0].id,identity.userId,anchor.issuedAt,after)
      : statement.bind(companies[0].id,identity.userId)).all()).results;
    if (!Array.isArray(rows) || rows.some(row => typeof row.cursorId !== 'string' || !/^[A-Za-z0-9_-]{1,96}$/.test(row.cursorId) ||
      typeof row.receiptNumber !== 'string' || row.kind !== 'RETAIL_SALE' || row.currency !== 'UGX' ||
      !Number.isSafeInteger(row.totalAmount) || row.totalAmount < 0 ||
      typeof row.issuedAt !== 'string' || !['ISSUED','VOIDED'].includes(row.receiptStatus))) return unavailable();
    const page = rows.slice(0,100);
    return respond({receipts:page.map(({receiptNumber,kind,totalAmount,currency,issuedAt,receiptStatus}) =>
      ({receiptNumber,kind,totalAmount,currency,issuedAt,receiptStatus})),
      nextCursor:rows.length>100 ? page[page.length-1].cursorId : null},200,requestId);
  } catch { return unavailable(); }
}
