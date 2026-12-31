import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.mjs";
import { openRehearsalDatabase } from "../portable/sqlite-d1.mjs";
import { readFileSync } from "node:fs";
import { bootstrapRehearsal } from "../portable/bootstrap.mjs";

test("actual Atlas cash issuance associates only a consented OID subject, preserves guests and rolls back atomically", async () => {
  const db = openRehearsalDatabase();
  try {
    bootstrapRehearsal(db.sqlite);
    const serviceToken = "synthetic-only-atlas-receipt-service";
    const phone = "+256700000001";
    let resolutionCalls = 0;
    const notices=[];
    const guestCredential="synthetic-guest-notice-credential-only";
    const redemptionCredential="synthetic-guest-redemption-credential-only";
    db.sqlite.exec(readFileSync(new URL("../schema/proposals/guest-receipt-links.sql",import.meta.url),"utf8"));
    let oidUnavailable = false;
    const OID = { async fetch(req) {
      const u = new URL(req.url);
      assert.equal(u.origin, "https://oid");
      const token = req.headers.get("authorization") || "";
      const actor = token.slice(7);
      if (!["synthetic-owner", "synthetic-customer", "synthetic-other"].includes(actor)) return new Response(null,{status:401});
      if (u.pathname === "/auth/verify") return Response.json({ok:true,user_id:actor,email:actor+"@local.invalid",email_verified:true});
      if (u.pathname === "/auth/me") return Response.json({ok:true,user:{id:actor,is_verified:1,phone_verified:true}});
      if(u.pathname==="/internal/atlas/guest-receipt-notice"){
        assert.equal(actor,"synthetic-owner");
        assert.equal(req.headers.get("x-otya-service"),"atlas-guest-notices");
        assert.equal(req.headers.get("x-otya-service-token"),guestCredential);
        const notice=await req.json();
        assert.equal(notice.phone_number,phone);
        assert.equal(notice.consent,true);
        assert.match(notice.link_token,/^[A-Za-z0-9_-]{32}$/);
        assert.equal(notice.message,undefined);
        notices.push(notice);
        return Response.json({ok:true,status:"accepted"},{status:202});
      }
      assert.equal(u.pathname, "/internal/atlas/receipt-recipient");
      assert.equal(actor, "synthetic-owner");
      assert.equal(req.headers.get("x-otya-service"), "atlas-receipts");
      assert.equal(req.headers.get("x-otya-service-token"), serviceToken);
      resolutionCalls++;
      if (oidUnavailable) return new Response(null,{status:503});
      const body = await req.json();
      assert.equal(typeof body.branch_id,"string");
      return Response.json({ok:true,recipient_subject:body.phone_number===phone ? "synthetic-customer" : null});
    }};
    const env={DB:db.DB,OID,OTYAPOINT_BOOTSTRAP_OWNER_ID:"synthetic-owner",PAYMENT_EXECUTION_ENABLED:"false",
      PROVIDER_EXECUTION_ENABLED:"false",PHONE_VERIFICATION_ENABLED:"false",ACCOUNT_EVENT_EMAIL_ENABLED:"false",
      CLIENT_AUTOMATIC_RECEIPTS_ENABLED:"true",CLIENT_RECEIPT_HISTORY_ENABLED:"true",CLIENT_RECEIPT_SERVICE_TOKEN:serviceToken,
      GUEST_RECEIPT_LINKS_ENABLED:"true",GUEST_RECEIPT_SMS_ENABLED:"true",
      ATLAS_GUEST_NOTICE_SERVICE_TOKEN:guestCredential,GUEST_RECEIPT_SERVICE_TOKEN:redemptionCredential};
    const call=(path,{actor="synthetic-owner",method="GET",body,headers={}}={})=>worker.fetch(new Request("https://opoint.invalid"+path,{
      method,headers:{authorization:"Bearer "+actor,...headers,...(body?{"content-type":"application/json"}:{})},...(body?{body:JSON.stringify(body)}:{})
    }),env);
    const created=await call("/v1/companies",{method:"POST",headers:{"idempotency-key":"receipt-company-01"},body:{displayName:"Synthetic Retail",branchName:"Main",ownerName:"Owner"}});
    assert.equal(created.status,201,await created.clone().text());
    const {data}=await created.json();
    db.sqlite.prepare("UPDATE companies SET status='ACTIVE' WHERE id=?").run(data.company.id);
    const headers={"x-company-id":data.company.id,"x-branch-id":data.branch.id};
    const post=(path,body,key)=>call(path,{method:"POST",body,headers:{...headers,"idempotency-key":key}});
    const productResponse=await post("/v1/products",{sku:"RECEIPT-01",name:"Synthetic item",costAmount:1000,sellingAmount:1500},"receipt-product-01");
    assert.equal(productResponse.status,201,await productResponse.clone().text());
    const product=(await productResponse.json()).data;
    assert.equal((await post("/v1/stock/opening",{productId:product.id,quantity:8,reason:"Synthetic stock"},"receipt-stock-001")).status,201);
    const drawer=await db.DB.prepare("SELECT id FROM cash_accounts WHERE company_id=?1").bind(data.company.id).first();
    const sessionResponse=await post("/v1/cash/sessions",{cashAccountId:drawer.id,openingAmount:0},"receipt-session-01");
    assert.equal(sessionResponse.status,201,await sessionResponse.clone().text());
    const session=(await sessionResponse.json()).data;
    const sale={paymentMethod:"CASH",cashSessionId:session.id,items:[{productId:product.id,quantity:1}]};
    const numberRequest={...sale,customerPhone:phone,customerReceiptRequested:true,expectedTotalAmount:1500};
    const count=table=>db.sqlite.prepare("SELECT count(*) AS n FROM "+table).get().n;
    assert.equal((await post("/v1/sales",{...numberRequest,recipientSubject:"synthetic-other"},"receipt-invalid-01")).status,400);
    assert.equal((await post("/v1/sales",{...sale,customerPhone:phone},"receipt-invalid-02")).status,400);
    assert.equal((await post("/v1/sales",{...numberRequest,expectedTotalAmount:0},"receipt-invalid-total")).status,400);
    const amountChanged=await post("/v1/sales",{...numberRequest,expectedTotalAmount:1200},"receipt-total-mismatch");
    assert.equal(amountChanged.status,409);
    assert.equal((await amountChanged.json()).error,"retail_total_changed");
    assert.equal(count("sales"),0);
    assert.equal(count("issued_receipts"),0);
    assert.equal(count("payment_intents"),0);
    assert.equal(resolutionCalls,0);
    const issued=await post("/v1/sales",numberRequest,"receipt-sale-001");
    assert.equal(issued.status,201,await issued.clone().text());
    const issuedBody=await issued.json();
    assert.equal(issuedBody.data.totalAmount,1500);
    assert.doesNotMatch(JSON.stringify(issuedBody),/synthetic-customer|256700000001/);
    assert.equal(count("customer_receipt_owners"),1);
    const owner=db.sqlite.prepare("SELECT receipt_id,identity_subject FROM customer_receipt_owners").get();
    assert.equal(owner.identity_subject,"synthetic-customer");
    assert.equal(owner.receipt_id,issuedBody.data.issuedReceiptId);
    const replay=await post("/v1/sales",{...numberRequest,customerPhone:"0700 000 001"},"receipt-sale-001");
    assert.ok([200,201].includes(replay.status));
    const replayBody=await replay.json();
    assert.equal(replayBody.idempotentReplay,true);
    assert.equal(replayBody.data.issuedReceiptId,issuedBody.data.issuedReceiptId);
    // A recovery reference is not a bearer capability. Only the original
    // authenticated cashier in the original branch may recover the result,
    // including when another active administrator knows the retry key.
    db.sqlite.prepare("INSERT INTO staff_memberships(id,company_id,branch_id,identity_subject,display_name,email,role_key,status) VALUES (?,?,?,?,?,?,?,?)").run("synthetic-admin-membership",data.company.id,data.branch.id,"synthetic-other","Other admin","synthetic-other@local.invalid","ADMIN","ACTIVE");
    const recover=(actor,key)=>call("/v1/retail/cash-sale-status",{actor,headers:{...headers,"idempotency-key":key}});
    const recorded=await recover("synthetic-owner","receipt-sale-001");
    assert.equal(recorded.status,200);
    assert.deepEqual((await recorded.json()).data,{receiptNumber:issuedBody.data.receiptNumber,status:"COMPLETED",totalAmount:1500,currency:"UGX"});
    assert.equal((await recover("synthetic-other","receipt-sale-001")).status,404);
    assert.equal((await recover("synthetic-owner","receipt-unknown-01")).status,404);
    assert.equal((await call("/v1/sales",{actor:"synthetic-other",method:"POST",body:numberRequest,headers:{...headers,"idempotency-key":"receipt-sale-001"}})).status,409);
    assert.equal(count("sales"),1);
    // Guest notification is a separate authorized action on a recent completed
    // sale, never part of cash posting. Missing consent or an unrelated actor
    // cannot trigger the paid transport. The provider is synthetic only.
    const guest={channel:"PRINT_SMS",customerConfirmed:true,phoneConfirmed:true,phone,receiptReference:issuedBody.data.receiptNumber};
    const send=(body=guest,actor="synthetic-owner")=>call("/v1/retail/guest-receipt-notice",{actor,method:"POST",body,headers});
    assert.equal((await send({...guest,phoneConfirmed:false})).status,400);
    assert.equal((await send(guest,"synthetic-other")).status,404);
    env.GUEST_RECEIPT_SMS_ENABLED="false";
    assert.equal((await send()).status,503);
    env.GUEST_RECEIPT_SMS_ENABLED="true";
    assert.equal(notices.length,0);
    const lookup=actor=>call("/v1/retail/purchase-lookup?receipt="+encodeURIComponent(guest.receiptReference),{actor,headers});
    const eligible=await lookup("synthetic-owner");
    assert.equal(eligible.status,200);
    assert.equal((await eligible.json()).data.guestNoticeAvailable,true);
    const otherLookup=await lookup("synthetic-other");
    assert.equal(otherLookup.status,200);
    assert.equal((await otherLookup.json()).data.guestNoticeAvailable,undefined);
    const [one,two]=await Promise.all([send(),send()]);
    const states=await Promise.all([one.json(),two.json()]);
    assert.deepEqual(states.map(x=>x.data.status).sort(),["ACCEPTED","NOT_RESERVED"]);
    assert.equal(notices.length,1);
    assert.equal((await (await lookup("synthetic-owner")).json()).data.guestNoticeStatus,"ACCEPTED");
    assert.equal(count("sales"),1);
    assert.equal(count("guest_receipt_links"),1);
    assert.doesNotMatch(JSON.stringify(db.sqlite.prepare("SELECT * FROM guest_receipt_links").get()),new RegExp(notices[0].link_token+"|"+phone.slice(1)));
    const redeemed=await worker.fetch(new Request("https://opoint.internal/internal/customer/guest-receipt",{
      method:"POST",headers:{"content-type":"application/json","x-otya-guest-receipt-token":redemptionCredential},
      body:JSON.stringify({token:notices[0].link_token,reference:guest.receiptReference})}),env);
    assert.equal(redeemed.status,200);
    assert.equal((await redeemed.json()).receipt.total,1500);


    assert.equal((await post("/v1/sales",{...numberRequest,customerPhone:"+256700000002"},"receipt-sale-001")).status,409);
    assert.equal((await post("/v1/sales",{...numberRequest,expectedTotalAmount:1200},"receipt-sale-001")).status,409);
    assert.equal(resolutionCalls,1);
    assert.equal((await post("/v1/sales",{...numberRequest,customerPhone:"+256700000002"},"receipt-sale-002")).status,201);
    oidUnavailable=true;
    assert.equal((await post("/v1/sales",numberRequest,"receipt-sale-003")).status,201);
    oidUnavailable=false;
    assert.equal(count("sales"),3);
    assert.equal(count("issued_receipts"),3);
    assert.equal(count("customer_receipt_owners"),1);
    const receiptHistory=await call("/v1/client/receipts",{actor:"synthetic-customer"});
    assert.equal(receiptHistory.status,200,await receiptHistory.clone().text());
    assert.equal((await receiptHistory.json()).receipts[0].receiptNumber,issuedBody.data.receiptNumber);
    assert.deepEqual((await (await call("/v1/client/receipts",{actor:"synthetic-other"})).json()).receipts,[]);
    // A forced ownership-insert error must roll back the actual cash batch.
    const before=Object.fromEntries(["sales","issued_receipts","customer_receipt_owners","journal_entries","stock_movements","payment_intents"].map(t=>[t,count(t)]));
    db.sqlite.exec("CREATE TRIGGER test_owner_failure BEFORE INSERT ON customer_receipt_owners BEGIN SELECT RAISE(ABORT,'synthetic forced ownership failure'); END;");
    const failed=await post("/v1/sales",numberRequest,"receipt-sale-004");
    assert.ok(failed.status>=400,await failed.clone().text());
    for(const [table,n] of Object.entries(before))assert.equal(count(table),n,table+" rolled back");
    // Verify no raw phone is in stored receipt or retry metadata.
    for(const row of db.sqlite.prepare("SELECT * FROM issued_receipts").all())assert.doesNotMatch(JSON.stringify(row),/256700000001|synthetic-customer/);
    for(const row of db.sqlite.prepare("SELECT * FROM idempotency_records").all())assert.doesNotMatch(JSON.stringify(row),/256700000001|synthetic-customer/);
  } finally { db.close(); }
});
