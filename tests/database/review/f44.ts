import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { user, type Scenario } from "../review-fixture";

const create = { candidateSessionId: "room", expectedRounds: 5, roundIds: [] as string[], meetingStart: "" };
const different = { ...create };
export const scenario: Scenario = {
  feature: 44, page: "assessments", endpoint: "hiring-committee-calibration-consensus-room",
  create, different,
  async prepare(origin, auth) {
    const endpoint = origin + "/api/v2/rj_interview/blind-pre-debrief-score-lock";
    const headers = (n: number) => ({ authorization: auth(n), "Content-Type": "application/json", "Idempotency-Key": randomUUID() });
    for (let i = 0; i < 5; i++) {
      const response = await fetch(endpoint, { method: "POST", headers: headers(201), body: JSON.stringify({
        candidateSessionId: "room", loopId: "round-" + i, interviewers: [user(204), user(205)],
      }) });
      assert.equal(response.status, 201);
      const { data } = await response.json();
      create.roundIds.push(data.id);
    }
    const schedule = origin + "/api/v2/rj_interview/" + scenario.endpoint;
    const seal = async (body: object, user: number, status: number) => {
      const r = await fetch(schedule, { method:"PUT", headers:headers(user), body:JSON.stringify(body) });
      assert.equal(r.status, status);
      await r.body?.cancel();
    };
    create.meetingStart = new Date(Date.now()+5000).toISOString();
    const subset = { ...create, roundIds: [create.roundIds[0]], expectedRounds:1 };
    await seal(subset,201,409);
    await seal(create,204,403);
    await seal(create,201,200);
    await seal(create,201,200);
    for (const [i,id] of create.roundIds.entries()) {
      for (const n of [204,205]) {
        const result = await fetch(endpoint, { method: "PATCH", headers: headers(n), body: JSON.stringify({
          id, expectedVersion: n - 203, rating: 4, evidenceQuotes: ["clip-" + i],
        }) });
        assert.equal(result.status, 200);
        await result.body?.cancel();
      }
    }
    Object.assign(different,subset);
    const remaining = Date.parse(create.meetingStart)-Date.now();
    if (remaining > 0) await new Promise(resolve => setTimeout(resolve,remaining+10));
    const partial = await fetch(schedule,{method:"POST",headers:headers(201),body:JSON.stringify(subset)});
    assert.equal(partial.status,409);
    await partial.body?.cancel();
  },
  async exercise(call,id) {
    const vote = { id, expectedVersion: 1, vote: "HIRE", reason: "evidence" };
    await call(201, "PATCH", 403, vote);
    await call(204, "PATCH", 200, vote);
    await call(205, "PATCH", 409, vote);
    await call(204, "PATCH", 409, { ...vote, expectedVersion: 2 });
    const final = await call(205, "PATCH", 200, { ...vote, expectedVersion: 2 });
    assert.deepEqual(final.payload_json.tally, { positive: 2, negative: 0, pending: 0 });
  },
};
