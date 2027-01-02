import { z } from "zod";
import { createStudioGrpc } from "../core/shared/studio_grpc";
import { authenticateServerRequest } from "../src/lib/server-auth-guard";
import { createAtomicUsageStateRepository } from "../core/shared/supabase_state_repository";
import { POST } from "../src/app/api/v2/rj_interview/live-rubric-star-scoring/handlers";

const envelope = z.object({
  key: z.string().trim().min(1).max(128).regex(/^[a-zA-Z0-9_.:-]+$/),
  evaluation: z.record(z.string(), z.unknown()),
  coach: z.object({
    id: z.uuid(),
    version: z.number().int().positive(),
    checkpoint: z.number().int().nonnegative(),
  }).optional(),
});
const sessions = createAtomicUsageStateRepository<{
  checkpoints: { candidateTurn?: string }[];
}>("rj_interview_core_f01_state_f01");

const server = createStudioGrpc("/r04.Rubric/Score", false, async (call) => {
  const request = envelope.safeParse(call.input);
  if (!request.success) return { status: 400, body: null };
  const { evaluation, key, coach } = request.data;
  const url = new URL("http://localhost/api/v2/rj_interview/live-rubric-star-scoring");
  url.searchParams.set("workspace", call.workspace);
  const headers = {
    authorization: call.authorization, "idempotency-key": key, "content-type": "application/json",
  };
  if (coach) {
    const auth = await authenticateServerRequest(new Request(url, { headers }), {
      requiredPermission: "core:read", explicitWorkspace: true, workspaceId: call.workspace,
    });
    if (!auth.ok) return { status: auth.response.status, body: null };
    const row = await sessions.findById(auth.principal.tenantId, coach.id);
    if (!row || row.actor_id !== auth.principal.actorId) return { status: 404, body: null };
    if (row.version !== coach.version) return { status: 409, body: null };
    const answer = row.payload_json.checkpoints[coach.checkpoint]?.candidateTurn;
    if (!answer) return { status: 400, body: null };
    evaluation.candidateResponse = answer;
    evaluation.sessionId = [coach.id, coach.version, coach.checkpoint].join(":");
  }
  const response = await POST(new Request(url, {
    method: "POST", headers, body: JSON.stringify(evaluation), signal: call.signal,
  }));
  return { status: response.status, body: response.ok ? await response.json() : null };
});

server.listen(51052, "127.0.0.1");
