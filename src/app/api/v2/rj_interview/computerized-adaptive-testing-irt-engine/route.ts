import { routes } from "../../../../../../core/review/workflow";
import { workflow } from "../../../../../../interview-engine/irt-adaptive/computerized_adaptive_testing_irt_engine_service";

export const runtime = "nodejs";
const handlers = routes(workflow);
export const GET = handlers.GET;
export const POST = handlers.POST;
export const PATCH = handlers.PATCH;
