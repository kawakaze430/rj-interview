import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { computeHmacSha256Hex } from "../../../core/shared/production_kernel";
import { user, type Scenario } from "../review-fixture";

const interviews = Array.from({ length: 50 },(_,i) => ({ token: String(i).padStart(64,"0"), score: i, consent: true }));
const create = { cohort: randomUUID(), rubricVersion: randomUUID(), dimension: "DEBUG", horizonDays: 90, interviews };
export const scenario: Scenario = {
  feature: 57, page: "outcomes", endpoint: "post-hire-90-180-day-predictive-validity-tracker", create,
  different: { ...create, horizonDays: 180 },
  async exercise(call,id) {
    const event = { id, sentAt: Date.now(), expectedVersion: 1, version: 1, action: "r03", cohort: create.cohort, horizonDays: 90, rubricVersion: create.rubricVersion,
      outcomes: interviews.map(i => ({ token: i.token, rating: Math.floor(i.score/10)+1, day: 90, consent: true })) };
    const sign = (input: typeof event) => ({ ...input, signature: computeHmacSha256Hex({
      purpose:"r03.outcomes.v1",workspace:user(101),event:input },process.env.RJ_R03_OUTCOMES_SECRET!) });
    const body = sign(event);
    await call(201,"PATCH",403,{...body,version:42});
    await call(201,"PATCH",403,sign({...event,sentAt:Date.now()-600000}));
    await call(201,"PATCH",409,sign({ ...event,horizonDays:180 }));
    const result = await call(201,"PATCH",200,body);
    assert.equal(result.payload_json.suppressed,false);
    assert.ok(!JSON.stringify(result).includes(interviews[0].token));
    await call(201,"PATCH",409,body);
    const next = await call(201,"PATCH",200,{ id, expectedVersion: 2, action: "withdraw", token: interviews[0].token });
    assert.equal(next.payload_json.suppressed,true);
  },
};
