import { mayRead } from "../../../../../../../enterprise/internal-mobility/directory";
import { z } from "zod";
import { authenticateServerRequest, noStoreJson } from "@/lib/server-auth-guard";
import { persisted, readRows, uid } from "../../../../../../../core/review/access";
import { boundedBody } from "../../../../../../../core/review/workflow";
import { DomainError } from "../../../../../../../core/shared/production_kernel";
import { verifyBadge } from "../../../../../../../enterprise/internal-mobility/internal_mobility_workforce_skills_verification_adapter";
import type { Mobility } from "../../../../../../../enterprise/internal-mobility/internal_mobility_workforce_skills_verification_schema";

export const runtime = "nodejs";
const requestSchema = z.strictObject({
  id: uid, signature: z.string().regex(/^[a-f0-9]{64}$/), workspace: uid.optional(),
});
const table = "rj_interview_internal_mobility_skills_f76";

// R19 must check a claim at consumption time. A valid old MAC by itself
// cannot establish that an employee is still sharing with this principal.
export async function POST(request: Request) {
  try {
    const input = requestSchema.parse(await boundedBody(request));
    const auth = await authenticateServerRequest(request, {
      requiredPermission: "core:read", explicitWorkspace: true, workspaceId: input.workspace,
    });
    if (!auth.ok) return auth.response;
    const a = auth.principal;
    const [row] = await persisted(table, a, () => readRows<Mobility>(table,a,{ id: input.id, limit: 1 }));
    await mayRead(row.payload_json.value,a);
    const claim = verifyBadge(row.payload_json.value, a, input.signature);
    return noStoreJson({ valid: true, claim, version: row.version });
  } catch (error) {
    const status = error instanceof z.ZodError ? 400 : error instanceof DomainError ? error.status : 503;
    return noStoreJson({ valid: false }, { status });
  }
}
