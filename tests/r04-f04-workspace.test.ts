import { test } from "node:test";
import assert from "node:assert/strict";
import * as route from "../src/app/api/v2/rj_interview/multilingual-accent-pacing-analysis/route";

test("F04 rejects ambiguous or blank workspace selection before processing any method", async () => {
  const id = "00000000-0000-0000-0000-000000000001";
  for (const method of ["GET", "POST", "PATCH", "DELETE"] as const) {
    for (const query of ["workspace=", "workspace=invalid", "workspace=" + id + "&workspace=" + id]) {
      const request = new Request("https://local.example/api/v2/rj_interview/multilingual-accent-pacing-analysis?" + query, { method });
      const response = await route[method](request);
      assert.equal(response.status, 400);
      assert.match(response.headers.get("cache-control") ?? "", /no-store/i);
      assert.equal((await response.json()).error.code, "INVALID_WORKSPACE");
    }
  }
});
