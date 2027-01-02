import assert from "node:assert/strict";
import test from "node:test";
import { listFilter } from "../core/recruiter/recruiter_async_screen_portals_service";
import { GET } from "../src/app/api/v2/rj_interview/recruiter-async-screen-portals/route";
import { CreateAsyncPortalSchema } from "../core/recruiter/recruiter_async_screen_portals_schema";

test("R04-F07 rejects unknown versions, duplicate selectors and out-of-bounds pages",async () => {
  assert.equal(listFilter.safeParse({limit:"101"}).success,false);
  assert.equal(listFilter.safeParse({status:"ANY"}).success,false);
  assert.deepEqual(listFilter.parse({q:"  term  "}),{q:"term",limit:"50"});
  assert.equal(CreateAsyncPortalSchema.safeParse({...sample,schemaVersion:2}).success,false);
  for (const query of ["workspace=no","workspace=a&workspace=b","status=PENDING&status=FAILED"]) {
    const res=await GET(new Request("https://local.example/api/v2/rj_interview/recruiter-async-screen-portals?"+query));
    assert.equal(res.status,400);
    assert.equal(res.headers.get("cache-control"),"no-store");
  }
});

import { allowedCallback } from "../core/recruiter/recruiter_async_screen_portals_adapter";
const sample={portalTitle:"Support",jobReqId:"s1",questionPrompts:["Why support?"]};
test("callback registration binds the tenant, host and exact path",()=>{
  const url="https://events.example.org/application";
  const config=JSON.stringify({t:[url]});
  assert.ok(CreateAsyncPortalSchema.safeParse(sample).success);
  assert.ok(allowedCallback("t",url,config));
  assert.ok(!allowedCallback("other",url,config));
  for(const target of [url+"/other",url+"?redirect=evil","http://events.example.org/application","https://events.example.org@evil.test/application"]) {
    assert.ok(!allowedCallback("t",target,config));
  }
});
