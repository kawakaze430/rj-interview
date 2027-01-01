import assert from "node:assert/strict";
import { user, type Scenario } from "../review-fixture";

const create = { candidateSessionId: user(727), loopId: "blind_%", aiCompositeScore: 82,
  interviewers: [user(204), user(205)] };
export const scenario: Scenario = {
  feature: 71, page: "trust-voice", endpoint: "blind-pre-debrief-score-lock", units: 2,
  create, different: { ...create, loopId: "different" },
  async exercise(call, id) {
    const { supabaseAdmin: db } = await import("@/lib/supabase/admin");
    const report = async () => {
      const {data,error} = await db.from("sessions").select("summary,insights,themes,sentiment")
        .eq("id",create.candidateSessionId).single();
      assert.ifError(error);
      return data;
    };
    const hidden = {summary:null,insights:null,themes:[],sentiment:null};
    assert.deepEqual(await report(),hidden);
    const fresh = {summary:"new result",insights:{score:82},themes:["new"],sentiment:{rating:4}};
    const generated = await db.from("sessions").update(fresh).eq("id",create.candidateSessionId).select("insights").single();
    assert.ifError(generated.error);
    assert.equal(generated.data?.insights,null);
    const patch = { id, expectedVersion: 1, rating: 4, evidenceQuotes: ["private quote"] };
    await call(201, "PATCH", 403, patch);
    await call(204, "PATCH", 400, { ...patch, submitInterviewerId: user(205) });
    const [a,b] = await Promise.all([204,205].map(async n => {
      // Let both connections race with the same expected revision.
      try { await call(n, "PATCH", 200, patch); return n; }
      catch (error) { assert.ok(error instanceof assert.AssertionError && error.actual === 409); return 0; }
    }));
    assert.equal([a,b].filter(Boolean).length, 1);
    const winner = a || b;
    const pending = winner === 204 ? 205 : 204;
    const spoof = "&viewer=" + user(winner);
    const locked = await call(pending, "GET", 200, undefined, "?id=" + id + spoof);
    const list = await call(pending, "GET", 200, undefined, "?q=%25&status=PENDING&limit=1" + spoof);
    for (const result of [locked, list]) assert.doesNotMatch(JSON.stringify(result), /private quote|aiCompositeScore|submissions/);
    assert.deepEqual(await call(pending, "GET", 200, undefined, "?q=private"), []);
    await call(winner, "PATCH", 409, { ...patch, expectedVersion: 2 });
    assert.deepEqual(await report(),hidden);
    const final = await call(pending, "PATCH", 200, { ...patch, expectedVersion: 2 });
    assert.equal(final.payload_json.debriefUnlocked, true);
    assert.equal(final.payload_json.aiCompositeScore, 82);
    assert.deepEqual(await report(),fresh);
    const { supabaseAdmin } = await import("@/lib/supabase/admin");
    const counts = await supabaseAdmin.from("rj_review_denials").select("blocked").eq("actor_id",user(pending))
      .eq("feature","rj_interview_blind_score_lock_f71").single();
    assert.ok(counts.data?.blocked >= 2);
  },
};
