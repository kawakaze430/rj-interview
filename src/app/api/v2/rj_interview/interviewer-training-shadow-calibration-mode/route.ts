import { routes } from "../../../../../../core/review/workflow";
import { workflow } from "../../../../../../scoring/shadow-calibration/interviewer_training_shadow_calibration_mode_service";

export const runtime = "nodejs";
const handlers = routes(workflow);
export const GET = handlers.GET;
export const POST = handlers.POST;
export const PATCH = handlers.PATCH;
