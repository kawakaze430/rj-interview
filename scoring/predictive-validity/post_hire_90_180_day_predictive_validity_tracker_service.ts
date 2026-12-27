import type { Workflow } from "../../core/review/workflow";
import { computeSha256Hex } from "../../core/shared/production_kernel";
import { create, patch, type Setup, type Study, type Edit } from "./post_hire_90_180_day_predictive_validity_tracker_schema";
import { freeze, ingest, summary } from "./post_hire_90_180_day_predictive_validity_tracker_adapter";

export const workflow: Workflow<Setup,Edit,Study> = {
  table: "rj_interview_predictive_validity_f57", create, patch, start: freeze, change: ingest, project: summary,
  describe: (v, owner) => ({ key: computeSha256Hex([v.cohort,v.dimension,v.rubricVersion,v.horizonDays]),
    label: v.dimension + " · " + v.horizonDays + "d", readers: [owner], status: v.version ? "COMPLETED" : "PENDING" }),
};
