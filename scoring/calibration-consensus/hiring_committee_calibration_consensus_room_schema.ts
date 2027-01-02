import { z } from "zod";
import { label, revision, uid } from "../../core/review/access";
import type { LockedLoop } from "../blind-score-lock/blind_pre_debrief_score_lock_schema";

export const create = z.strictObject({
  candidateSessionId: label,
  expectedRounds: z.number().int().min(1).max(10),
  roundIds: z.array(uid).min(1).max(10),
  meetingStart: z.iso.datetime(),
}).refine(v => v.expectedRounds === v.roundIds.length && new Set(v.roundIds).size === v.expectedRounds);
export const patch = z.strictObject({
  ...revision, vote: z.enum(["STRONG_HIRE", "HIRE", "LEAN_NO_HIRE", "NO_HIRE"]),
  reason: z.string().trim().min(1).max(1000),
});
export type Setup = z.output<typeof create>;
export type Vote = z.output<typeof patch>;
export type Round = LockedLoop & { id: string; version: number; checksum: string };
type Entry = Pick<Vote,"vote" | "reason"> & { by: string; previous: string; at: string; digest: string };
export interface Room {
  synthesis?: import("./synthesis").Synthesis;
  candidateSessionId: string;
  cutoff: string;
  rounds: Round[];
  voters: string[];
  votes: Entry[];
}
