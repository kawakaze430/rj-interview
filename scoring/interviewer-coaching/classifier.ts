import { z } from "zod";
import { check, requireAccess, type Actor } from "../../core/review/access";
import { computeHmacSha256Hex, computeSha256Hex, TenantCircuitBreaker, timingSafeEqualHex } from "../../core/shared/production_kernel";
import type { Setup, FlaggedUtterance } from "./human_interviewer_quality_coaching_analytics_schema";

const result = z.strictObject({
  flags: z.array(z.strictObject({ index:z.number().int().nonnegative(),
    kind:z.enum(["LEGAL_RISK_PROTECTED_CLASS","LEADING_QUESTION"]) })).max(1000),
});

export function verifyTranscript(input: Setup, actor: Actor,
  secret = process.env.RJ_COACHING_FEED_KEY, now=Date.now()) {
  if (!input.source) return;
  const { signature,...source } = input.source;
  requireAccess(!!secret && secret.length>=32 && timingSafeEqualHex(signature,
    computeHmacSha256Hex({ purpose:"coaching.v1", tenant:actor.tenantId, reviewer:actor.actorId,
      input:{ ...input,source } },secret)));
  check(source.endedAt<=now && now-source.endedAt<86400000,"Stale transcript.");
}

export async function classify(input: Setup, actor: Actor, send: typeof fetch = fetch,
  endpoint=process.env.RJ_R38_AUDIT_URL, token=process.env.RJ_R38_AUDIT_TOKEN,
  breaker=TenantCircuitBreaker.shared("review.f50.r38")) {
  if (!input.source?.allowR38) return { classifier:"RULES" as const, flags:[] };
  try {
    const url = new URL(endpoint ?? "");
    if (url.protocol!=="https:" || url.username || url.password || !token) throw new Error("Configuration");
    const turns=input.turns.filter(t=>t.speaker==="INTERVIEWER");
    const prompts=turns.map(t=>t.utterance.replace(/\S+@\S+|\b\d[\d ()+-]{6,}\d\b/g,"[redacted]"));
    return await breaker.run(actor.tenantId,async()=>{
      const body=JSON.stringify({ task:"coaching.v1",prompts });
      const response=await send(url,{ method:"POST",body,redirect:"error",signal:AbortSignal.timeout(2600),
        headers:{ "Content-Type":"application/json",Authorization:"Bearer "+token,
          "Idempotency-Key":computeSha256Hex([actor.tenantId,actor.actorId,input.source?.signature]) } });
      if (!response.ok) throw new Error("Classifier unavailable");
      const flags:FlaggedUtterance[]=result.parse(await response.json()).flags.map(({index,kind})=>{
        if (!turns[index]) throw new Error("Invalid source");
        return { turnId:turns[index].turnId,flagType:kind,matchedRule:"R38" };
      });
      return {classifier:"R38" as const,flags};
    });
  } catch { return {classifier:"FALLBACK" as const,flags:[]}; }
}

export interface AuditLabel { expected: boolean; flagged: boolean; postCallMs: number }
export function evaluateAudit(rows: AuditLabel[]) {
  const positives=rows.filter(r=>r.expected);
  const recall=positives.length ? positives.filter(r=>r.flagged).length/positives.length : null;
  const late=rows.filter(r=>!Number.isFinite(r.postCallMs)||r.postCallMs<0||r.postCallMs>=5000).length;
  return { recall, late, falsePositives:rows.filter(r=>!r.expected && r.flagged).length,
    passes:recall!==null && recall>=0.95 && late===0 };
}
