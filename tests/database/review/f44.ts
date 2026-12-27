import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { user, type Scenario } from "../review-fixture";

const create = { candidateSessionId: "room", expectedRounds: 5, roundIds: [] as string[], meetingStart: "" };
const different = { ...create };
export const scenario: Scenario = {
  feature: 44, page: "assessment-ops", endpoint: "hiring-committee-calibration-consensus-room",
  create, different,
  async prepare(origin, auth) {
    const endpoint = origin + "/api/v2/rj_interview/blind-pre-debrief-score-lock";
    for (let i = 0; i < 5; i++) {
      const headers = (n: number) => ({ authorization: auth(n), "Content-Type": "application/json", "Idempotency-Key": randomUUID() });
      const response = await fetch(endpoint, { method: "POST", headers: headers(201), body: JSON.stringify({
        candidateSessionId: "room", loopId: "round-" + i, interviewers: [user(204), user(205)],
      }) });
      assert.equal(response.status, 201);
      const { data } = await response.json();
      create.roundIds.push(data.id);
      for (const n of [204,205]) {
        const result = await fetch(endpoint, { method: "PATCH", headers: headers(n), body: JSON.stringify({
          id: data.id, expectedVersion: n - 203, rating: 4, evidenceQuotes: ["clip-" + i],
        }) });
        assert.equal(result.status, 200);
        await result.body?.cancel();
      }
    }
    create.meetingStart = new Date().toISOString();
    different.meetingStart = new Date(Date.now() + 1).toISOString();
    await new Promise(resolve => setTimeout(resolve, 20));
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
