import test from "node:test";
import assert from "node:assert/strict";
import { studioListFilters } from "../src/app/api/v2/rj_interview/coding-whiteboard-system-design-sim/handlers";

test("Studio search forwards normalized filters and rejects ambiguous queries", () => {
  const read = (query: string) => studioListFilters(new URL("https://app.test/?" + query));
  assert.deepEqual(read("status=DEGRADED&q=%20design%20&limit=100"), {
    status: "DEGRADED", search: "design",
  });
  assert.deepEqual(read("q=%20"), {});
  for (const query of ["status=SKIPPED", "q=a&q=b", "limit=0", "limit=101", "limit=3.5", "q=" + "x".repeat(201)]) {
    assert.throws(() => read(query), { code: "INVALID_QUERY", status: 400 });
  }
});
