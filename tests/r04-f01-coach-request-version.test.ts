import assert from "node:assert/strict";
import test from "node:test";
import { isSupportedMockCoachRequest } from "../core/ai/ai_mock_interview_coach_contract";

test("mock coach accepts explicit numeric v1 and unversioned legacy requests only", () => {
  assert.equal(isSupportedMockCoachRequest({}), true);
  assert.equal(isSupportedMockCoachRequest({ schemaVersion: 1 }), true);
  for (const schemaVersion of [null, "1", true, 0, 2, {}, []]) {
    assert.equal(isSupportedMockCoachRequest({ schemaVersion }), false);
  }
});
