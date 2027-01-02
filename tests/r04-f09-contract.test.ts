import assert from "node:assert/strict";
import test from "node:test";
import { listFilter } from "../auth/rebac/r22_authzed_rebac_tenant_isolation_service";
import { GET } from "../src/app/api/v2/rj_interview/r22-authzed-rebac-tenant-isolation/route";
import { CreateRebacCheckSchema } from "../auth/rebac/r22_authzed_rebac_tenant_isolation_schema";

test("R04-F09 rejects unknown versions, duplicate selectors and out-of-bounds pages",async () => {
  assert.equal(listFilter.safeParse({limit:"101"}).success,false);
  assert.equal(listFilter.safeParse({status:"ANY"}).success,false);
  assert.deepEqual(listFilter.parse({q:"  term  "}),{q:"term",limit:"50"});
  assert.equal(CreateRebacCheckSchema.safeParse({...sample,schemaVersion:2}).success,false);
  for (const query of ["workspace=no","workspace=a&workspace=b","status=PENDING&status=FAILED"]) {
    const res=await GET(new Request("https://local.example/api/v2/rj_interview/r22-authzed-rebac-tenant-isolation?"+query));
    assert.equal(res.status,400);
    assert.equal(res.headers.get("cache-control"),"no-store");
  }
});

import {authorize,permissionRequest,proofSchema} from "../auth/rebac/r22_authzed_rebac_tenant_isolation_adapter";
const sample={tuple:{resourceType:"session",resourceId:"s1",relation:"owner",subjectType:"user",subjectId:"self"},permission:"write"};
const actor={tenantId:"org",actorId:"a",permissions:["core:read","core:write"] as const};
test("the requester cannot impersonate another user or grant itself a relationship",async()=>{
  const input=CreateRebacCheckSchema.parse({...sample,simulateDegraded:true});
  const request=permissionRequest(actor,input);
  assert.equal(request.resource.objectId,"org:s1");
  assert.equal(request.subject.object.objectId,"org:a");
  assert.equal("relation" in request,false);
  assert.equal((await authorize(actor,input)).allowed,false);
  assert.equal(proofSchema.safeParse({permissionship:"PERMISSIONSHIP_HAS_PERMISSION"}).success,false);
  assert.throws(()=>permissionRequest(actor,{...input,tuple:{...input.tuple,subjectId:"b"}}));
  assert.throws(()=>permissionRequest(actor,{...input,tuple:{...input.tuple,resourceId:"other:s1"}}));
});
