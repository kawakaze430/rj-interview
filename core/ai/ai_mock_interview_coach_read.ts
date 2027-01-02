import { createSupabaseAuthLookup, hashSecretSha256, type AuthLookupPort } from "@/lib/server-auth-guard";
import type { CoreStateRow } from "../shared/production_kernel";
import type { MockCoachPayload } from "./ai_mock_interview_coach_schema";

type Identity = ReturnType<NonNullable<AuthLookupPort["getBearerUser"]>>;
const pending = new Map<string, Identity>();
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

// Only concurrent requests can share an in-flight identity verification.
// No resolved credential, membership, rate decision or session is cached.
function verify(token: string, authenticate: NonNullable<AuthLookupPort["getBearerUser"]>): Identity {
  const key = hashSecretSha256(token);
  const existing = pending.get(key);
  if (existing) return existing;
  if (pending.size >= 1024) return authenticate(token);
  const request = authenticate(token).finally(() => { pending.delete(key); });
  pending.set(key, request);
  return request;
}

export function prepareCoachRead(url: URL) {
  const id = url.searchParams.get("id");
  if (!id || !uuid.test(id)) return undefined;
  const base = createSupabaseAuthLookup();
  let record: CoreStateRow<MockCoachPayload> | null = null;
  let admission: { tenant: string; allowed: boolean; remaining: number; retryAfterSeconds: number } | undefined;
  const lookup: AuthLookupPort = {
    ...base,
    getBearerUser(token) {
      if (!base.getBearerUser) throw new Error("Missing identity verifier");
      return verify(token, base.getBearerUser);
    },
    async findPrimaryMembership(userId, workspaceId) {
      if (!uuid.test(userId) || (workspaceId !== undefined && !uuid.test(workspaceId))) return null;
      const { supabaseAdmin } = await import("@/lib/supabase/admin");
      const { data, error } = await supabaseAdmin.rpc("rj_mock_coach_read", {
        p_actor: userId, p_workspace: workspaceId ?? null, p_session: id,
      });
      if (error) throw new Error("Session read unavailable");
      if (data === null) return null;
      const { decision, record: row, role, workspaceId: tenant } = data;
      if (typeof tenant !== "string" || !uuid.test(tenant) || (workspaceId && tenant !== workspaceId) ||
          !["OWNER", "ADMIN", "MEMBER", "VIEWER"].includes(role) ||
          typeof decision?.allowed !== "boolean" || !Number.isSafeInteger(decision.remaining) ||
          decision.remaining < 0 || !Number.isSafeInteger(decision.retryAfterSeconds) ||
          decision.retryAfterSeconds < 0 || (row !== null &&
            (!decision.allowed || row?.tenant_id !== tenant || row.id !== id.toLowerCase() ||
             "create_request_fingerprint" in row))) throw new Error("Invalid session read");
      admission = { tenant, allowed: decision.allowed, remaining: decision.remaining,
        retryAfterSeconds: decision.retryAfterSeconds };
      record = row;
      return { workspaceId: tenant, role };
    },
    async admitWorkspace(tenant) {
      if (!admission || tenant !== admission.tenant) throw new Error("Missing admission");
      return admission;
    },
  };
  return { lookup, value: () => record };
}
