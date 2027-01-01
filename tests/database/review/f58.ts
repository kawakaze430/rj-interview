import assert from "node:assert/strict";
import { user, type Scenario } from "../review-fixture";

const create = { session: "abc", track: "data", target: "L5", reviewer: user(204), revision: 1,
  skills: ["scale","systems","analysis"].map(skill=>({skill,max:100,bars:[0,55,67,77,85,93]})),
  evidence: ["scale","systems","analysis"].map(skill=>({skill,score:71,revision:1,source:"round"})) };
export const scenario: Scenario = {
  feature: 58, page: "outcomes", endpoint: "enterprise-career-ladder-leveling-mapper-l3-l8", create,
  different: { ...create, session: "def" },
  async exercise(call,id) {
    const v = await call(204,"GET",200,undefined,"?id=" + id);
    assert.equal(v.payload_json.awaitingIndependentLabel,true);
    assert.equal("recommended" in v.payload_json || "target" in v.payload_json,false);
    const patch = { id, expectedVersion: 1, digest: v.payload_json.digest, level: "L5", rationale: "verified" };
    await call(201,"PATCH",403,patch);
    const result = await call(204,"PATCH",200,patch);
    assert.equal(result.payload_json.agreement,true);
    await call(204,"PATCH",409,patch);
  },
};
