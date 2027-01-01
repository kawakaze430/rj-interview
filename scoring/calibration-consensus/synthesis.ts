import { z } from "zod";
import { computeSha256Hex, TenantCircuitBreaker } from "../../core/shared/production_kernel";
import type { Room } from "./hiring_committee_calibration_consensus_room_schema";

const response = z.strictObject({
  summary: z.string().trim().min(1).max(1600),
  sources: z.array(z.number().int().positive()).min(1).max(10),
});
export interface Synthesis {
  source: "R38" | "LOCAL";
  summary: string;
  sources: number[];
}

// Do not transmit IDs, names, video links, votes, raw quotes or transcripts.
// Only signed, locked round scores contribute to the external summary.
export async function synthesize(room: Room, tenant: string, send: typeof fetch = fetch,
  endpoint = process.env.RJ_R38_CONSENSUS_URL, secret = process.env.RJ_R38_CONSENSUS_TOKEN,
  breaker = TenantCircuitBreaker.shared("review.r38")): Promise<Synthesis> {
  const evidence = room.rounds.map((r,index) => {
    const ratings = Object.values(r.submissions).map(entry => entry.rating);
    return { round:index+1, count:ratings.length, min:Math.min(...ratings), max:Math.max(...ratings),
      mean:ratings.reduce((a,b) => a+b,0)/ratings.length };
  });
  const sources = evidence.map(item => item.round);
  const fallback: Synthesis = { source:"LOCAL", sources,
    summary:evidence.map(item => "Round " + item.round + " mean " + item.mean.toFixed(2) +
      " (range " + item.min + "–" + item.max + ")").join(". ") };
  if (!endpoint || !secret) return fallback;
  try {
    const url = new URL(endpoint);
    if (url.protocol !== "https:" || url.username || url.password) return fallback;
    return await breaker.run(tenant,async () => {
      const body = JSON.stringify({ task:"cross-round-summary.v1",evidence });
      const result = await send(url,{ method:"POST",signal:AbortSignal.timeout(1500),redirect:"error",
        headers:{ "Content-Type":"application/json",Authorization:"Bearer "+secret,
          "Idempotency-Key":computeSha256Hex([tenant,room.rounds.map(r => r.checksum),body]) },body });
      if (!result.ok) throw new Error("Summary unavailable.");
      const parsed = response.parse(await result.json());
      if (parsed.sources.length !== sources.length || !sources.every(id => parsed.sources.includes(id)))
        throw new Error("Summary is missing rounds.");
      return { source:"R38" as const,...parsed };
    });
  } catch { return fallback; }
}
