import assert from "node:assert/strict";
import type { Scenario } from "../review-fixture";

const create = { consent: true, interviewSessionId: "session_50", expectedRubricDimensions: ["scale"],
  turns: [{ turnId: "1", speaker: "INTERVIEWER", utterance: "How old are you?", durationSec: 5 }] };
export const scenario: Scenario = {
  feature: 50, page: "labs", endpoint: "human-interviewer-quality-coaching-analytics", create,
  different: { ...create, interviewSessionId: "different" },
  async exercise(call, id) {
    const bad = { ...create,source:{provider:"R10",endedAt:Date.now(),signature:"0".repeat(64),allowR38:true} };
    await call(201,"POST",403,bad);
    assert.deepEqual(await call(204, "GET", 200), []);
    const change = { id, expectedVersion: 1, action: "note", reviewerNotes: "personal" };
    await call(204, "PATCH", 404, change);
    const saved = await call(201, "PATCH", 200, change);
    assert.equal(saved.payload_json.privateDigestOnly, true);
    await call(201, "PATCH", 409, change);
    const erased = await call(201, "PATCH", 200, { id, action: "withdraw", expectedVersion: 2 });
    assert.deepEqual(erased.payload_json, { withdrawn: true });
    assert.deepEqual((await call(201, "POST", 200, create)).payload_json, { withdrawn: true });
  },
};
