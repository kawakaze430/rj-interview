import assert from "node:assert/strict";
import test from "node:test";
import { validateRubricSchemaVersion } from "../core/live/live_rubric_star_scoring_contract";

test("accepts explicit v1 and legacy rubric requests without a version", () => {
  assert.doesNotThrow(() => validateRubricSchemaVersion({ schemaVersion: 1 }));
  assert.doesNotThrow(() => validateRubricSchemaVersion({ sessionId: "practice" }));
});

test("rejects unsupported or malformed explicit schema versions without coercion", () => {
  for (const schemaVersion of [2, 0, -1, 1.1, "1", null, true, {}, []]) {
    assert.throws(() => validateRubricSchemaVersion({ schemaVersion }), {
      code: "UNSUPPORTED_SCHEMA_VERSION",
      status: 400,
      details: { supportedVersions: [1] },
    });
  }
});
