import assert from "node:assert/strict";
import { user, type Scenario } from "../review-fixture";

const create = { participant: user(204), bankRevision: "v1", candidateSessionId: "irt", fixedFormItemCount: 2,
  bank: [1,2].map(n => ({ itemId: "i"+n, difficultyB: 0, discriminationA: 1, guessingC: 0.2,
    prompt: "item "+n, options: ["a","b"], answer: 2 })) };
export const scenario: Scenario = {
  feature: 67, page: "assessment-ops", endpoint: "computerized-adaptive-testing-irt-engine", create,
  different: { ...create, bankRevision: "v2" },
  async exercise(call,id) {
    await call(201,"POST",400,{...create,fixedFormItemCount:99});
    await call(201,"POST",403,{...create,fixedForm:{itemIds:["i1","i2"],signature:"0".repeat(64)}});
    const body = { id, expectedVersion: 1, choice: 1, itemId: "i1" };
    await call(201,"PATCH",403,body);
    await call(204,"PATCH",200,body);
    await call(204,"PATCH",409,body);
    const v = await call(204,"GET",200,undefined,"?id="+id);
    assert.doesNotMatch(JSON.stringify(v), /"answer"|difficultyB/);
    assert.equal(v.payload_json.count,1);
    const final = await call(204,"PATCH",200,{ ...body, expectedVersion: 2, itemId: "i2" });
    assert.equal(final.payload_json.itemsSaved,null);
    assert.equal(final.payload_json.meetsBenchmark,null);
    assert.equal(typeof final.payload_json.responseSpanMs,"number");
    assert.equal(final.payload_json.reason,"EXHAUSTED");
  },
};
