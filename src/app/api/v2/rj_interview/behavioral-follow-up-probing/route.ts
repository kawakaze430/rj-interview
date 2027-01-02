import { z } from "zod";
import { authenticateServerRequest, noStoreJson } from "@/lib/server-auth-guard";
import { DomainError } from "../../../../../../core/shared/production_kernel";
import {
  ownedPlan, createPlan, advancePlan, listPlans, filters, removePlan,
} from "../../../../../../core/behavioral/behavioral_follow_up_probing_service";
import {
  CreateBehavioralProbingSchema, UpdateBehavioralProbingSchema,
} from "../../../../../../core/behavioral/behavioral_follow_up_probing_schema";

function failure(error: unknown) {
  if (error instanceof DomainError) return error;
  if (error instanceof z.ZodError || error instanceof SyntaxError) {
    return new DomainError("INVALID_REQUEST","Check the v1 request fields and query.",400);
  }
  return new DomainError("UNAVAILABLE","Probing is temporarily unavailable.",503);
}

function progress(run: () => ReturnType<typeof createPlan>) {
  let stopped = false;
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    cancel() { stopped = true; },
    async start(controller) {
      function emit(event: string, data: unknown) {
        if (!stopped) controller.enqueue(encoder.encode("event: " + event + "\ndata: " + JSON.stringify(data) + "\n\n"));
      }
      emit("probing.plan.started",{schemaVersion:1});
      try {
        const result = await run();
        for (const probe of result.data.payload_json.plan.rankedProbes) emit("probing.question",probe);
        emit("probing.plan.completed",result);
      } catch (error) {
        const {code,message,status} = failure(error);
        emit("probing.plan.failed",{code,message,status});
      } finally {
        if (!stopped) controller.close();
      }
    },
  });
  return new Response(stream,{ headers: {
    "Content-Type":"text/event-stream; charset=utf-8","Cache-Control":"no-store","X-Accel-Buffering":"no",
  }});
}

async function dispatch(request: Request) {
  const params = new URL(request.url).searchParams;
  const method = request.method;
  try {
    for (const key of params.keys()) {
      if (params.getAll(key).length > 1) throw new DomainError("DUPLICATE_QUERY","Repeated query field.",400);
    }
    const workspaceId = z.uuid().optional().parse(params.get("workspace") ?? undefined);
    const auth = await authenticateServerRequest(request,{
      explicitWorkspace:true,workspaceId,
      requiredPermission:method === "GET" ? "core:read" : method === "DELETE" ? "core:delete" : "core:write",
    });
    if (!auth.ok) return auth.response;
    const actor = auth.principal;
    params.delete("workspace");
    if (params.has("schemaVersion")) {
      z.literal("1").parse(params.get("schemaVersion"));
      params.delete("schemaVersion");
    }
    if (method === "GET") {
      if (params.has("id")) return noStoreJson({data:await ownedPlan(actor,params.get("id") ?? "")});
      return noStoreJson(await listPlans(actor,filters.parse(Object.fromEntries(params))));
    }
    if (method === "DELETE") {
      return noStoreJson(await removePlan(actor,params.get("id") ?? "",params.get("expectedVersion")));
    }
    const body: unknown = await request.json();
    const run = method === "POST"
      ? () => createPlan(actor,CreateBehavioralProbingSchema.parse(body),request.headers.get("idempotency-key"))
      : () => advancePlan(actor,UpdateBehavioralProbingSchema.parse(body));
    if (params.get("stream")==="sse" || request.headers.get("accept")?.includes("text/event-stream")) {
      if (method === "POST") CreateBehavioralProbingSchema.parse(body);
      else UpdateBehavioralProbingSchema.parse(body);
      return progress(run);
    }
    const result = await run();
    return noStoreJson(result,{status:method === "POST" && !result.replayed ? 201 : 200});
  } catch (error) {
    const {code,message,status} = failure(error);
    return noStoreJson({error:{code,message}},{status});
  }
}

export { dispatch as GET, dispatch as POST, dispatch as PATCH, dispatch as DELETE };
