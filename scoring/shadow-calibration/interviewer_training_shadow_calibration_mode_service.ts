import { after } from "next/server";
import { flush } from "./panel-delivery";
import type { Workflow } from "../../core/review/workflow";
import { computeSha256Hex } from "../../core/shared/production_kernel";
import { create, patch, type Setup, type Edit, type Calibration } from "./interviewer_training_shadow_calibration_mode_schema";
import { assign, revise, report } from "./interviewer_training_shadow_calibration_mode_adapter";

export const workflow: Workflow<Setup,Edit,Calibration> = {
  table: "rj_interview_shadow_calibration_f65", create, patch, start: assign,
  describe: v => ({ key: computeSha256Hex([v.trainee,v.track]), readers: [v.grader,v.trainee], label: v.track,
    status: v.expires ? "COMPLETED" : "RUNNING" }),
  change: (v,p,a) => {
    const next = revise(v,p,a);
    if (process.env.RJ_R18_PANEL_ENDPOINT && next.expires !== v.expires) {
      after(async () => { try { await flush(a); } catch { console.warn("R18 role delivery pending"); } });
    }
    return next;
  }, project: (v,a) => report(v,a),
};
