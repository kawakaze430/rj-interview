/**
 * Deployment-owned aggregate Aural pool health signal. A 2xx health response means
 * the configured internal pool is ready. Unconfigured, malformed, slow, or
 * unavailable health signals select deterministic fallback; no candidate data is sent.
 */
export interface MockCoachPoolHealth { isDegraded(): Promise<boolean> }

export function createMockCoachPoolHealth(
  rawUrl = process.env.AURAL_POOL_HEALTH_URL,
  options: { timeoutMs?: number; ttlMs?: number } = {},
): MockCoachPoolHealth {
  let url: URL | undefined;
  try {
    const parsed = new URL(rawUrl ?? "");
    const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname);
    if ((parsed.protocol === "https:" || (parsed.protocol === "http:" && loopback))
        && !parsed.username && !parsed.password && !parsed.search && !parsed.hash) url = parsed;
  } catch { /* invalid or absent configuration selects the fallback */ }
  const timeoutMs = options.timeoutMs ?? 120;
  const ttlMs = options.ttlMs ?? 1_000;
  let cached: { degraded: boolean; expires: number } | undefined;
  let pending: Promise<boolean> | undefined;
  async function probe(): Promise<boolean> {
    if (!url) return true;
    try {
      const response = await fetch(url, { method: "GET", cache: "no-store",
        redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
      const degraded = !response.ok;
      await response.body?.cancel();
      return degraded;
    } catch {
      return true;
    }
  }
  return {
    async isDegraded() {
      if (cached && cached.expires > Date.now()) return cached.degraded;
      if (pending) return pending;
      pending = probe().then(degraded => {
        cached = { degraded, expires: Date.now() + ttlMs };
        return degraded;
      }).finally(() => { pending = undefined; });
      return pending;
    },
  };
}
