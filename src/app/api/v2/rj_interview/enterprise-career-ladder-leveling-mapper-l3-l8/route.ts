import { routes } from "../../../../../../core/review/workflow";
import { workflow } from "../../../../../../scoring/career-ladder-mapper/enterprise_career_ladder_leveling_mapper_l3_l8_service";

export const runtime = "nodejs";
const handlers = routes(workflow);
export const GET = handlers.GET;
export const POST = handlers.POST;
export const PATCH = handlers.PATCH;
