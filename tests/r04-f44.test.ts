import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { actor } from "./review-actors";
import { freeze, packet, cast } from "../scoring/calibration-consensus/hiring_committee_calibration_consensus_room_adapter";
import { create } from "../scoring/calibration-consensus/hiring_committee_calibration_consensus_room_schema";

const panel = [actor(204).actorId, actor(205).actorId];
const rounds = Array.from({ length: 5 }, (_, i) => ({
  id: randomUUID(), candidateSessionId: "s", loopId: "r" + i, version: 3, checksum: randomUUID(),
  aiCompositeScore: 81, interviewers: panel, submissions: Object.fromEntries(panel.map(id =>
    [id, { rating: 4, evidenceQuotes: ["clip:" + i], submittedAt: "2026-11-01T00:00:00Z" }])),
}));
const setup = { candidateSessionId: "s", expectedRounds: 5, roundIds: rounds.map(r => r.id), meetingStart: "2026-11-02T00:00:00Z" };
const plan = { round_ids: setup.roundIds, cutoff: setup.meetingStart };
test("F44 requires all five timely, distinct, locked rounds and renders an immutable packet", () => {
  assert.equal(create.safeParse({ ...setup, roundIds: [rounds[0].id] }).success, false);
  assert.throws(() => freeze(setup, rounds.slice(1), plan));
  assert.throws(() => freeze({ ...setup, meetingStart: "2026-10-01T00:00:00Z" }, rounds, plan));
  const start = performance.now();
  const room = freeze(setup, rounds, plan, Date.UTC(2027,0));
  const result = JSON.stringify(packet(room));
  assert.ok(performance.now() - start < 400);
  assert.match(result, /clip:4/);
  const input = { vote: "HIRE" as const, reason: "evidence", id: "r", expectedVersion: 1 };
  const voted = cast(room, input, actor(204));
  assert.throws(() => cast(voted, input, actor(204)));
  assert.throws(() => cast(voted, input, actor(201)));
  assert.equal(cast(voted, input, actor(205)).votes[1].previous, voted.votes[0].digest);
});

test("F44 a caller cannot drop four rounds or move the sealed cutoff", () => {
  const subset = create.parse({ ...setup, expectedRounds: 1, roundIds: [rounds[0].id] });
  assert.throws(() => freeze(subset, rounds.slice(0,1), plan, Date.UTC(2027,0)));
  assert.throws(() => freeze(setup, rounds, { ...plan, cutoff: "2026-11-03T00:00:00Z" }));
  const extra = actor(206).actorId;
  const changed = rounds.map((r,i) => i ? r : { ...r, interviewers: [...panel, extra],
    submissions: { ...r.submissions, [extra]:r.submissions[panel[0]] } });
  assert.equal(freeze(setup,changed,plan,Date.UTC(2027,0)).voters.length,3);
});

test("F44 summary cites all rounds, withholds reviewer evidence and degrades on partial sources", async () => {
  const { synthesize } = await import("../scoring/calibration-consensus/synthesis");
  const room = freeze(setup,rounds,plan,Date.UTC(2027,0));
  const summarize = (sources: number[]) => synthesize(room,actor(201).tenantId,async (_,request) => {
    const body = String(request?.body);
    if (body.includes("clip:") || body.includes(panel[0]) || body.includes(setup.roundIds[0]))
      throw new Error("Private evidence transmitted");
    return Response.json({summary:"Consistent ratings",sources});
  },"https://example.test/summary",randomUUID(), { run: async (tenant,operation) => {
    assert.equal(tenant,actor(201).tenantId);
    return operation();
  }});
  assert.equal((await summarize([1,2,3,4,5])).source,"R38");
  assert.equal((await summarize([1,2])).source,"LOCAL");
});
