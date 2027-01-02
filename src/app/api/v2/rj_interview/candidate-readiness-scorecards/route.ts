import { z } from "zod";
import { authenticateServerRequest, noStoreJson } from "@/lib/server-auth-guard";
import { DomainError } from "../../../../../../core/shared/production_kernel";
import { create,read,update,remove } from "../../../../../../core/candidate/candidate_readiness_scorecards_service";
import { CreateReadinessScorecardSchema,UpdateReadinessScorecardSchema } from "../../../../../../core/candidate/candidate_readiness_scorecards_schema";

function failure(error:unknown) {
  if (error instanceof DomainError) return error;
  if (error instanceof z.ZodError || error instanceof SyntaxError)
    return new DomainError("INVALID_REQUEST","Invalid v1 input or query.",400);
  return new DomainError("UNAVAILABLE","Operation unavailable.",503);
}

async function handle(request:Request) {
  try {
    const method=request.method;
    const params=new URL(request.url).searchParams;
    for (const key of params.keys()) {
      if (params.getAll(key).length!==1) throw new DomainError("AMBIGUOUS_QUERY","Duplicate query parameter.",400);
    }
    const workspaceId=z.uuid().optional().parse(params.get("workspace") ?? undefined);
    const auth=await authenticateServerRequest(request,{
      explicitWorkspace:true,workspaceId,
      requiredPermission:method==="GET"?"core:read":method==="DELETE"?"core:delete":"core:write",
    });
    if (!auth.ok) return auth.response;
    const actor=auth.principal;
    if (params.has("schemaVersion")) z.literal("1").parse(params.get("schemaVersion"));
    params.delete("workspace");
    params.delete("schemaVersion");
    const stream=params.get("stream")==="sse" || request.headers.get("accept")?.includes("text/event-stream");
    params.delete("stream");
    if (method==="GET") return noStoreJson(await read(actor,params));
    if (method==="DELETE") return noStoreJson(await remove(actor,params));
    const input=(method==="POST"?CreateReadinessScorecardSchema:UpdateReadinessScorecardSchema).parse(await request.json());
    const run=()=>method==="POST"?create(actor,input,request.headers.get("idempotency-key")):update(actor,input);
    if (!stream) {
      const output=await run();
      return noStoreJson(output,{status:method==="POST"&&!output.replayed?201:200});
    }
    const encoder = new TextEncoder();
    let cancelled=false;
    return new Response(new ReadableStream({
      cancel() {cancelled=true;},
      async start(controller) {
        const send=(name:string,data:unknown)=>{
          if (!cancelled) controller.enqueue(encoder.encode("event: "+name+"\ndata: "+JSON.stringify(data)+"\n\n"));
        };
        send("started",{feature:"R04-F08",schemaVersion:1});
        try {send("completed",await run());}
        catch(error) {
          const {status,code,message}=failure(error);
          send("failed",{status,code,message});
        } finally {if (!cancelled) controller.close();}
      },
    }),{headers:{"Content-Type":"text/event-stream","Cache-Control":"no-store","X-Accel-Buffering":"no"}});
  } catch(error) {
    const {status,code,message}=failure(error);
    return noStoreJson({error:{code,message}},{status});
  }
}

export {handle as GET,handle as POST,handle as PATCH,handle as DELETE};
