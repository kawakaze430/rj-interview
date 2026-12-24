import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CORE_STATE_TABLES, activityTable, listPersonalActivity } from "../core/shared/supabase_state_repository";
import { timingSafeEqualHex } from "../core/shared/production_kernel";
import { GET } from "../src/app/api/v2/rj_interview/studio-activity/route";

test("activity uses the exact SQL allowlist and rejects malformed feature identifiers", async () => {
  const sql = readFileSync("supabase/migrations/202612240001_core_state_access.sql", "utf8");
  assert.equal(new Set(CORE_STATE_TABLES).size, 80);
  CORE_STATE_TABLES.forEach((table, index) => {
    const ordinal = String(index + 1).padStart(2, "0");
    assert.equal(table.slice(-3), "f" + ordinal);
    assert.ok(sql.includes("'" + table + "'"));
    assert.equal(activityTable("R04-F" + ordinal), table);
  });
  for (const feature of ["", "R04-F00", "R04-F81", "R04-F001", "R04-F10 ", CORE_STATE_TABLES[0]]) {
    assert.equal(activityTable(feature), null);
  }
  await assert.rejects(listPersonalActivity(CORE_STATE_TABLES[0], { actorId: "a", tenantId: "t" }, " "),
    { code: "ACTIVITY_UNAVAILABLE" });
});

test("activity route rejects ambiguous requests and API keys before querying the database", async () => {
  const url = "https://example.test/api/v2/rj_interview/studio-activity?feature=R04-F71";
  assert.equal((await GET(new Request(url + "&feature=R04-F02"))).status, 400);
  for (const name of ["authorization", "x-api-key"]) {
    const res = await GET(new Request(url, { headers: { [name]: "dlv_test" } }));
    assert.equal(res.status, 401);
    assert.equal(res.headers.get("cache-control"), "no-store");
  }
});

test("hex comparison rejects truncation, empty and malformed data", () => {
  for (const bad of ["", "a", "gg", "00zz", "abab "]) {
    assert.equal(timingSafeEqualHex(bad, bad), false);
  }
  assert.equal(timingSafeEqualHex("A0", "a0"), true);
});
