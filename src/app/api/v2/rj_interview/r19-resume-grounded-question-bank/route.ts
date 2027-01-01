import { noStoreJson } from "@/lib/server-auth-guard";
import * as handlers from "./handlers";

export const runtime = "nodejs";

function dispatch(method: "GET" | "POST" | "PATCH" | "DELETE") {
  return async (request: Request) => {
    const params = new URL(request.url).searchParams;
    const workspaces = params.getAll("workspace");
    if (workspaces.length > 1 || (workspaces.length === 1 &&
        !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(workspaces[0]))) {
      return noStoreJson({ error: { code: "INVALID_WORKSPACE", message: "Select a single valid workspace." } }, { status: 400 });
    }
    return handlers[method](request);
  };
}

export const GET = dispatch("GET");
export const POST = dispatch("POST");
export const PATCH = dispatch("PATCH");
export const DELETE = dispatch("DELETE");
