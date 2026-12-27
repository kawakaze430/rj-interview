import { routes } from "../../../../../../core/review/workflow";
import { workflow } from "../../../../../../scoring/blind-score-lock/blind_pre_debrief_score_lock_service";

export const runtime = "nodejs";
const handlers = routes(workflow);
export const GET = handlers.GET;
export const POST = handlers.POST;
export const PATCH = handlers.PATCH;
