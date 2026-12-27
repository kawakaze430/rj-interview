import { routes } from "../../../../../../core/review/workflow";
import { workflow } from "../../../../../../scoring/interviewer-coaching/human_interviewer_quality_coaching_analytics_service";

export const runtime = "nodejs";
const handlers = routes(workflow);
export const GET = handlers.GET;
export const POST = handlers.POST;
export const PATCH = handlers.PATCH;
