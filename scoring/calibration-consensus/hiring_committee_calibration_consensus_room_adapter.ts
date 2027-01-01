import { check, requireAccess, type Actor } from "../../core/review/access";
import { computeSha256Hex } from "../../core/shared/production_kernel";
import { complete } from "../blind-score-lock/blind_pre_debrief_score_lock_adapter";
import type { Setup, Round, Room, Vote } from "./hiring_committee_calibration_consensus_room_schema";

export function freeze(input: Setup, rounds: Round[], plan: { round_ids: string[]; cutoff: string }, now = Date.now()): Room {
  const cutoff = Date.parse(input.meetingStart);
  check(Date.parse(plan.cutoff) === cutoff && plan.round_ids.length === rounds.length &&
    plan.round_ids.every((id,i) => id === input.roundIds[i]), "The sealed schedule must match every round.");
  check(cutoff <= now && rounds.length === input.expectedRounds, "Meeting has not opened or rounds are missing.");
  const voters = [...new Set(rounds.flatMap(r => r.interviewers))];
  for (const [i, r] of rounds.entries()) {
    check(r.id === input.roundIds[i] && r.candidateSessionId === input.candidateSessionId &&
      complete(r) &&
      r.interviewers.every(id => Date.parse(r.submissions[id].submittedAt) <= cutoff),
    "Every round must be locked by its panel before the meeting.");
  }
  return { candidateSessionId: input.candidateSessionId, cutoff: input.meetingStart, rounds, voters, votes: [] };
}

export function cast(room: Room, input: Vote, actor: Actor): Room {
  requireAccess(room.voters.includes(actor.actorId));
  check(!room.votes.some(v => v.by === actor.actorId), "Vote already recorded.");
  const previous = room.votes.at(-1)?.digest ?? computeSha256Hex(room.rounds);
  const entry = { vote: input.vote, reason: input.reason, by: actor.actorId, at: new Date().toISOString(), previous };
  return { ...room, votes: [...room.votes, { ...entry, digest: computeSha256Hex([actor.tenantId, entry]) }] };
}

export function packet(room: Room) {
  const ratings = room.rounds.flatMap(r => Object.values(r.submissions).map(s => s.rating));
  const positive = room.votes.filter(v => v.vote === "HIRE" || v.vote === "STRONG_HIRE").length;
  return { ...room, meanRating: ratings.reduce((sum, n) => sum + n, 0) / ratings.length,
    tally: { positive, negative: room.votes.length - positive, pending: room.voters.length - room.votes.length } };
}
