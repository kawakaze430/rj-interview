import { routes } from "../../../../../../core/review/workflow";
import { workflow } from "../../../../../../scoring/calibration-consensus/hiring_committee_calibration_consensus_room_service";

export const runtime = "nodejs";
const handlers = routes(workflow);
export const GET = handlers.GET;
export const POST = handlers.POST;
export const PATCH = handlers.PATCH;
