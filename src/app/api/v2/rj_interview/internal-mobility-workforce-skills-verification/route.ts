import { routes } from "../../../../../../core/review/workflow";
import { workflow } from "../../../../../../enterprise/internal-mobility/internal_mobility_workforce_skills_verification_service";

export const runtime = "nodejs";
const handlers = routes(workflow);
export const GET = handlers.GET;
export const POST = handlers.POST;
export const PATCH = handlers.PATCH;
