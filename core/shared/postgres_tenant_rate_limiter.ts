import { DomainError } from "./production_kernel";

export interface TenantRateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export function createPostgresTenantRateLimiter(
  scope: string,
  capacity = 60,
  refillPerSecond = 2,
) {
  return {
    async consume(tenantId: string, cost = 1): Promise<TenantRateLimitResult> {
      const { supabaseAdmin } = await import("@/lib/supabase/admin");
      const { data, error } = await supabaseAdmin.rpc("rj_interview_core_consume_rate_bucket", {
        p_tenant_id: tenantId,
        p_scope: scope,
        p_capacity: capacity,
        p_refill_per_second: refillPerSecond,
        p_cost: cost,
      });

      if (
        error || !data || typeof data.allowed !== "boolean" ||
        !Number.isSafeInteger(data.remaining) || data.remaining < 0 ||
        !Number.isSafeInteger(data.retryAfterSeconds) || data.retryAfterSeconds < 0
      ) {
        throw new DomainError("RATE_LIMIT_UNAVAILABLE", "The shared rate limiter is unavailable.", 503);
      }
      return {
        allowed: data.allowed,
        remaining: data.remaining,
        retryAfterSeconds: data.retryAfterSeconds,
      };
    },
  };
}
