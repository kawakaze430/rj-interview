import { authenticateServerRequest, noStoreJson } from "@/lib/server-auth-guard";
import { activityTable, listPersonalActivity } from "../../../../../../core/shared/supabase_state_repository";
import { DomainError, TenantCircuitBreaker } from "../../../../../../core/shared/production_kernel";

const reader = TenantCircuitBreaker.shared("studio.activity");

export async function GET(request: Request): Promise<Response> {
  const features = new URL(request.url).searchParams.getAll("feature");
  const table = features.length === 1 && activityTable(features[0]);
  if (!table) return noStoreJson({ error: { message: "Select a single valid feature." } }, { status: 400 });
  // This endpoint is intentionally cookie-only. Do not mix a session with an explicit key.
  if (request.headers.has("authorization") || request.headers.has("x-api-key")) {
    return noStoreJson({ error: { message: "Use a signed-in browser session." } }, { status: 401 });
  }
  const auth = await authenticateServerRequest(request, { requiredPermission: "core:read" });
  if (!auth.ok) return auth.response;
  try {
    const { createClient } = await import("@/lib/supabase/server");
    const client = await createClient();
    // getAuthUser in the guard verified identity with the Auth server. Only forward
    // the user's token here. The database also verifies JWT claims and membership.
    const { data, error } = await client.auth.getSession();
    const jwt = data.session?.access_token;
    if (error || !jwt) return noStoreJson({ error: { message: "Sign in again." } }, { status: 401 });
    const items = await reader.run(auth.principal.tenantId, () => listPersonalActivity(table, auth.principal, jwt));
    return noStoreJson({ items });
  } catch (cause) {
    if (cause instanceof DomainError && cause.status === 401) {
      return noStoreJson({ error: { message: cause.message } }, { status: 401 });
    }
    return noStoreJson({ error: { message: "Activity is temporarily unavailable." } },
      { status: 503, headers: { "Retry-After": "15" } });
  }
}
