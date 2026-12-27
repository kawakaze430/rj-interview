import { routes } from "../../../../../../core/review/workflow";
import { workflow } from "../../../../../../scoring/longitudinal-calibration/longitudinal_talent_graph_outcome_calibration_service";

export const runtime = "nodejs";
const handlers = routes(workflow);
export const GET = handlers.GET;
export const POST = handlers.POST;
export const PATCH = handlers.PATCH;
