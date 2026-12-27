import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { user, type Scenario } from "../review-fixture";

const create = { employeeId: user(204), manager: user(206), assessment: randomUUID(),
  skillAssessments: [{ skillName: "Cloud", verifiedScore: 98, targetThreshold: 70 }] };
export const scenario: Scenario = {
  feature: 76, page: "mobility-ai", endpoint: "internal-mobility-workforce-skills-verification", create,
  different: { ...create, assessment: randomUUID() },
  async exercise(call,id) {
    const read = () => call(206,"GET",404,undefined,"?id=" + id);
    await read();
    await call(204,"PATCH",200,{ id, action: "accept", expectedVersion: 1 });
    await call(204,"PATCH",409,{ id, action: "share", expectedVersion: 1 });
    await call(204,"PATCH",200,{ id, action: "share", expectedVersion: 2 });
    const manager = await call(206,"GET",200,undefined,"?id=" + id);
    assert.deepEqual(Object.keys(manager.payload_json),["badge"]);
    await call(206,"PATCH",403,{ id, action: "hide", expectedVersion: 3 });
    await call(204,"PATCH",200,{ id, action: "hide", expectedVersion: 3 });
    await read();
    await call(204,"PATCH",200,{ id, action: "revoke", expectedVersion: 4 });
    await read();
  },
};
