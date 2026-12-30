import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { workspaceDestinations, resolveWorkspaceSection, workspaceSectionHash, requireWorkspaceList } from "../app/workspace/workspace-navigation.ts";
const access={active:true,manage:true,finance:true,setup:false};
test("owner sees every business area, without ordinary company setup",()=>{
 const ids=workspaceDestinations(access).map(x=>x.id);
 assert.deepEqual(ids,["overview","catalog","purchases","finance","staff","duties","invitations"]);
 assert.equal(workspaceDestinations({...access,setup:true}).at(-1).id,"activation");
});
test("staff and inactive memberships do not see unauthorized destinations",()=>{
 const staff=workspaceDestinations({active:true,manage:false,finance:false,setup:false});
 assert.deepEqual(staff.map(x=>x.id),["overview","catalog","purchases"]);
 assert.equal(resolveWorkspaceSection("#workspace-finance",staff),"overview");
 assert.equal(resolveWorkspaceSection("#workspace-staff",staff),"overview");
 assert.deepEqual(workspaceDestinations({active:false,manage:false,finance:false,setup:false}).map(x=>x.id),["overview"]);
});
test("all legacy section hashes are preserved; unknown destinations fall back safely",()=>{
 const entries=workspaceDestinations({...access,setup:true});
 for(const {id} of entries)assert.equal(resolveWorkspaceSection(workspaceSectionHash(id),entries),id);
 for(const hash of ["","foo","#workspace-unknown","#workspace-finance-extra","#finance"])assert.equal(resolveWorkspaceSection(hash,entries),"overview");
});
test("malformed records cannot become an apparently successful zero",()=>{
 assert.deepEqual(requireWorkspaceList({data:[]}),[]);
 assert.deepEqual(requireWorkspaceList({data:[{id:"x"}]}),[{id:"x"}]);
 for(const data of [null, undefined, {}, [null], [1], [[]]])assert.throws(()=>requireWorkspaceList({data}));
});
test("each operational section is mounted only when selected and existing permission gates remain",()=>{
 const source=readFileSync(new URL("../app/workspace/workspace-client.tsx",import.meta.url),"utf8");
 for(const [id,component] of [["catalog","ProductCatalog"],["purchases","PurchaseLookup"],["finance","FinanceControlPanel"]])assert.match(source,new RegExp('activeSection === "'+id+'"[^\n]*<'+component));
 assert.match(source,/aria-current=\{activeSection===item.id\?"page":undefined\}/);
 assert.match(source,/window.addEventListener\("popstate"/);
 assert.match(source,/companyStatus === "SETUP"/);
 assert.match(source,/setCompanyDataReady\(!failed\)/);
});
