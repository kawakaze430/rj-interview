import { check, persisted, readRows, requireAdmin } from "../../core/review/access";
import type { Workflow } from "../../core/review/workflow";
import { computeSha256Hex } from "../../core/shared/production_kernel";
import type { LockedLoop } from "../blind-score-lock/blind_pre_debrief_score_lock_schema";
import { create, patch, type Setup, type Vote, type Room } from "./hiring_committee_calibration_consensus_room_schema";
import { synthesize } from "./synthesis";
import { cast, freeze, packet } from "./hiring_committee_calibration_consensus_room_adapter";

export const workflow: Workflow<Setup,Vote,Room> = {
  table: "rj_interview_calibration_consensus_f44", create, patch,
  async start(input, actor) {
    requireAdmin(actor);
    const table = "rj_interview_blind_score_lock_f71";
    const { supabaseAdmin } = await import("@/lib/supabase/admin");
    const plan = await persisted(table, actor, async () => {
      const { data, error } = await supabaseAdmin.from("rj_committee_plans").select("round_ids,cutoff")
        .eq("workspace",actor.tenantId).eq("coordinator",actor.actorId)
        .eq("session_key",input.candidateSessionId).maybeSingle();
      if (error) throw error;
      check(data, "Seal the meeting before opening a packet.");
      return data;
    });
    const rounds = await persisted(table, actor, () => Promise.all(input.roundIds.map(async id => {
      const [row] = await readRows<LockedLoop>(table, actor, { id, limit: 1 });
      return { ...row.payload_json.value, id, version: row.version, checksum: row.audit_checksum };
    })));
    const room = freeze(input, rounds, plan);
    return { ...room, synthesis: await synthesize(room, actor.tenantId) };
  },
  describe: (v, owner) => ({
    label: v.candidateSessionId, key: computeSha256Hex(v.candidateSessionId), readers: [owner, ...v.voters],
    status: v.votes.length === v.voters.length ? "COMPLETED" : "RUNNING",
  }),
  change: cast, project: packet,
};
