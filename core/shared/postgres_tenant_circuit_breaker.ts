import { DomainError } from "./production_kernel";

/** Scope must be a stable provider/operation identifier, not user input. */
export function createPostgresTenantCircuitBreaker(scope: string) {
  async function send(
    tenantId: string,
    event: "acquire" | "success" | "failure",
    epoch: string | null = null,
  ) {
    const { supabaseAdmin } = await import("@/lib/supabase/admin");
    const { data, error } = await supabaseAdmin.rpc("rj_interview_core_circuit_event", {
      p_tenant: tenantId,
      p_scope: scope,
      p_event: event,
      p_epoch: epoch,
    });
    if (error || !data) throw unavailable();
    return data;
  }

  function unavailable() {
    return new DomainError("CIRCUIT_UNAVAILABLE", "The shared circuit breaker is unavailable.", 503);
  }

  return {
    /** Wrap only the downstream dependency operation. Calls racing an outage may already be in flight. */
    async run<T>(tenantId: string, operation: () => Promise<T>): Promise<T> {
      const grant = await send(tenantId, "acquire");
      if (grant.epoch === null && Number.isSafeInteger(grant.retryAfterSeconds) && grant.retryAfterSeconds > 0) {
        throw new DomainError("CIRCUIT_OPEN", "The downstream dependency is temporarily unavailable.", 503, {
          retryAfterSeconds: grant.retryAfterSeconds,
        });
      }
      if (typeof grant.epoch !== "string" || grant.epoch.length !== 36) throw unavailable();
      let result: T;
      try {
        result = await operation();
      } catch (cause) {
        // Do not mask upstream errors or replay a failure settlement after a network error.
        try { await send(tenantId, "failure", grant.epoch); } catch { console.error("Tenant circuit settlement failed", { scope, outcome: "failure" }); }
        throw cause;
      }
      // A failed settlement must not invite retry of an already successful downstream operation.
      try { await send(tenantId, "success", grant.epoch); } catch { console.error("Tenant circuit settlement failed", { scope, outcome: "success" }); }
      return result;
    },
  };
}
