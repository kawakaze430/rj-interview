import type { Workflow } from "../../core/review/workflow";
import { create, patch, type Setup, type Change, type Cohort } from "./longitudinal_talent_graph_outcome_calibration_schema";
import { start, update, metrics } from "./longitudinal_talent_graph_outcome_calibration_adapter";

export const workflow: Workflow<Setup,Change,Cohort> = {
  table: "rj_interview_longitudinal_talent_graph_f78", create, patch, start, change: update, project: metrics,
  describe: (v, owner) => ({ key: v.cohort, label: v.cohort, readers: [owner], status: "COMPLETED" }),
};
