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
test("F44 requires all five timely, distinct, locked rounds and renders an immutable packet", () => {
  assert.equal(create.safeParse({ ...setup, roundIds: [rounds[0].id] }).success, false);
  assert.throws(() => freeze(setup, rounds.slice(1)));
  assert.throws(() => freeze({ ...setup, meetingStart: "2026-10-01T00:00:00Z" }, rounds));
  const start = performance.now();
  const room = freeze(setup, rounds, Date.UTC(2027,0));
  const result = JSON.stringify(packet(room));
  assert.ok(performance.now() - start < 400);
  assert.match(result, /clip:4/);
  const input = { vote: "HIRE" as const, reason: "evidence", id: "r", expectedVersion: 1 };
  const voted = cast(room, input, actor(204));
  assert.throws(() => cast(voted, input, actor(204)));
  assert.throws(() => cast(voted, input, actor(201)));
  assert.equal(cast(voted, input, actor(205)).votes[1].previous, voted.votes[0].digest);
});
