import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const print=readFileSync(new URL("../app/workspace/customer-receipt-print.ts",import.meta.url),"utf8");
const screen=readFileSync(new URL("../app/workspace/purchase-lookup.tsx",import.meta.url),"utf8");
test("print opens a distinct customer-only document, with safe text insertion and no external resources",()=>{
 assert.match(print,/popup\.opener=null/);assert.match(print,/node\.textContent=value/);assert.match(print,/doc\.body\.replaceChildren\(main\)/);assert.match(print,/@media print/);assert.match(print,/popup\.print\(\)/);
 assert.doesNotMatch(print,/innerHTML|outerHTML|document\.write|\bfetch\(|https?:/);
});
test("only the server customer projection is passed to the printer; unsupported print is explained",()=>{
 assert.match(screen,/p\.customerReceipt &&/);assert.match(screen,/printCustomerReceipt\(p\.customerReceipt!\)/);assert.match(screen,/Allow the receipt print window/);assert.match(screen,/Customer print is unavailable/);
});
