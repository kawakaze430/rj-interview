import { routes } from "../../../../../../core/review/workflow";
import { workflow } from "../../../../../../scoring/predictive-validity/post_hire_90_180_day_predictive_validity_tracker_service";

export const runtime = "nodejs";
const handlers = routes(workflow);
export const GET = handlers.GET;
export const POST = handlers.POST;
export const PATCH = handlers.PATCH;
