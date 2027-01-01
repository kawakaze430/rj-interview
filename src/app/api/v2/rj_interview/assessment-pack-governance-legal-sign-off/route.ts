import { routes } from "../../../../../../core/review/workflow";
import { workflow } from "../../../../../../compliance/pack-governance/assessment_pack_governance_legal_sign_off_service";

export const runtime = "nodejs";
const handlers = routes(workflow);
export const GET = handlers.GET;
export const POST = handlers.POST;
export const PATCH = handlers.PATCH;
