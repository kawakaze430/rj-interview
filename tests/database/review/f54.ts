import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { user, type Scenario } from "../review-fixture";

const create = { packKey: "pack", prompt: "rubric", HR: user(206), LEGAL: user(207), BAR_RAISER: user(208) };
export const scenario: Scenario = {
  feature: 54, page: "governance", endpoint: "assessment-pack-governance-legal-sign-off",
  create, different: { ...create, prompt: "revised" },
  async exercise(call,id) {
    const { digest } = (await call(206,"GET",200,undefined,"?id=" + id)).payload_json;
    await call(201,"PATCH",409,{ id, expectedVersion: 1, action: "publish" });
    for (const n of [206,207,208]) {
      await call(n,"PATCH",200,{ id, expectedVersion: n-205, action: "approve", digest });
    }
    await call(201,"PATCH",409,{ id, expectedVersion: 3, action: "publish" });
    const approved = await call(201,"PATCH",200,{ id, expectedVersion: 4, action: "publish" });
    assert.equal(approved.payload_json.published, true);
    await call(201,"PATCH",200,{ id, expectedVersion: 5, action: "execute", digest, run: randomUUID() });
    await call(206,"PATCH",200,{ id, expectedVersion: 6, action: "revoke" });
    await call(201,"PATCH",409,{ id, expectedVersion: 7, action: "execute", digest, run: randomUUID() });
  },
};
