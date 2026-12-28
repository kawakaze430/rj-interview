import type { Workflow } from "../../core/review/workflow";
import { computeSha256Hex } from "../../core/shared/production_kernel";
import { create, patch, type Setup, type Mapping, type Edit } from "./enterprise_career_ladder_leveling_mapper_l3_l8_schema";
import { freeze, decide, projection } from "./enterprise_career_ladder_leveling_mapper_l3_l8_adapter";

export const workflow: Workflow<Setup,Edit,Mapping> = {
  table: "rj_interview_career_ladder_maps_f58", create, patch, start: freeze, change: decide, project: projection,
  describe: (v, owner) => ({ key: computeSha256Hex([v.session,v.track,v.revision]), label: v.session,
    readers: [owner,v.reviewer], status: v.decision ? "COMPLETED" : "PENDING" }),
};
