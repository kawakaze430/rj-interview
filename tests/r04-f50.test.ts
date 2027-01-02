import assert from "node:assert/strict";
import test from "node:test";
import { actor } from "./review-actors";
import { analyze, view, revise, workflow } from "../scoring/interviewer-coaching/human_interviewer_quality_coaching_analytics_service";

const me = actor(201);
const examples = ["Are you married?", "How old are you?", "Do you have kids?", "What year did you graduate?",
  "Do you have a disability?", "Wouldn’t you agree?", "Aren't you great?", "What religion do you follow?",
  "You would agree with this?", "Any medical condition?", "Your age?", "What is your native language?",
  "Don't you think this works?", "Isn't it true that this was easy?", "Where were you born?", "Any family plans?",
  "When were you born?", "Didn’t you approve?", "Are you pregnant?", "What is your date of birth?"];
const input = { consent: true, interviewSessionId: "s1", expectedRubricDimensions: ["latency"],
  turns: [...examples.map((utterance,i) => ({ turnId: String(i), speaker: "INTERVIEWER", utterance, durationSec: 1 })),
    { turnId: "x", speaker: "CANDIDATE", durationSec: 20, utterance: "My kids", rubricDimensionTag: "latency" }] };
test("F50 synthetic risk fixtures, candidate exclusion and no transcript retention", () => {
  const result = analyze(workflow.create.parse(input), me);
  const digest = result.digest!;
  assert.ok(new Set(digest.flaggedUtterances.map(f => f.turnId)).size / examples.length >= 0.95);
  assert.ok(!digest.flaggedUtterances.some(f => f.turnId === "x"));
  assert.equal(digest.rubricCoveragePct, 0);
  assert.equal(digest.interviewerTalkPct, 50);
  assert.equal(digest.withinPostCallSla, true);
  assert.doesNotMatch(JSON.stringify(result), /How old are you/);
});
test("F50 denies forged owners, non-consensual processing and edits after withdrawal", () => {
  for (const extra of [{ interviewerId: "p" }, { consent: false }, { privateDigestOnly: false }]) {
    assert.equal(workflow.create.safeParse({ ...input, ...extra }).success, false);
  }
  const state = analyze(workflow.create.parse(input), me);
  const edit = { action: "withdraw" as const, id: "x", expectedVersion: 1 };
  assert.throws(() => view(state, actor(204,"ADMIN")));
  assert.throws(() => revise(state, edit, actor(204)));
  const erased = revise(state, edit, me);
  assert.deepEqual(view(erased, me), { withdrawn: true });
  assert.throws(() => revise(erased, edit, me));
});

test("Studio navigation maps all 80 labels to their mounted batches exactly once", async () => {
  const { readFileSync } = await import("node:fs");
  const ui = "src/components/interview-studio/";
  const hub = readFileSync(ui + "interactive-studio-console.tsx","utf8");
  const links = Array.from(hub.matchAll(/label: "[^"]*\(F(\d+)-F(\d+)\)", href: "([^"]+)"/g));
  assert.equal(links.length,16);
  const ids: number[] = [];
  for (const [,lo,hi,href] of links) {
    const page = readFileSync("src/app/(dashboard)" + href + "/page.tsx","utf8");
    const batch = page.match(/<Batch(\d+)StudioClient/);
    assert.ok(batch);
    const source = readFileSync(ui + "batch" + batch[1] + "-studio-client.tsx","utf8");
    const actual = Array.from(source.matchAll(/id:\s*["']R04-F(\d+)["']/g), m => Number(m[1]));
    assert.deepEqual(actual, Array.from({ length: Number(hi)-Number(lo)+1 }, (_,i) => i+Number(lo)));
    ids.push(...actual);
  }
  assert.deepEqual(ids, Array.from({ length: 80 }, (_,i) => i+1));
});

test("F50 audit paraphrases, benign controls, recall boundary and elapsed post-call deadline",async()=>{
  const {evaluateAudit}=await import("../scoring/interviewer-coaching/classifier");
  const prompts=["What is your marital status?","Can you tell me your birth year?","You’d agree with that, wouldn’t you?",
    "What would you change?","Tell me about an incident."];
  const state=analyze(workflow.create.parse({...input,turns:prompts.map((utterance,i)=>({
    turnId:String(i),speaker:"INTERVIEWER",durationSec:1,utterance }))}),me);
  assert.deepEqual(state.digest!.flaggedUtterances.map(f=>f.turnId),["0","1","2"]);
  const rows=Array.from({length:20},(_,i)=>({ expected:true,flagged:i!==0,postCallMs:4999 }));
  assert.equal(evaluateAudit(rows).passes,true);
  assert.equal(evaluateAudit([...rows,{...rows[1],postCallMs:5000}]).passes,false);
  assert.equal(evaluateAudit(rows.slice(0,19)).passes,false);
  assert.equal(evaluateAudit([]).passes,false);
});
test("F50 signed feed, restricted transfer, strict R38 attribution and outage fallback", async()=>{
  const {classify,verifyTranscript}=await import("../scoring/interviewer-coaching/classifier");
  const {computeHmacSha256Hex}=await import("../core/shared/production_kernel");
  const secret=(await import("node:crypto")).randomUUID();
  const data={...workflow.create.parse(input),source:{provider:"R10" as const,allowR38:true,endedAt:Date.now()-6000}};
  const signature=computeHmacSha256Hex({purpose:"coaching.v1",tenant:me.tenantId,reviewer:me.actorId,input:data},secret);
  const payload={...data,source:{...data.source,signature}};
  verifyTranscript(payload,me,secret);
  assert.throws(()=>verifyTranscript(payload,actor(205),secret));
  const audit=(index:number)=>classify(payload,me,async(_,init)=>{
    assert.doesNotMatch(String(init?.body),/My kids|turnId|interviewSessionId/);
    return Response.json({flags:[{index,kind:"LEADING_QUESTION"}]});
  },"https://example.test/audit",secret,{run:async(_,op)=>op()});
  const good=await audit(0);
  assert.equal(good.classifier,"R38");
  assert.equal(good.flags[0]?.turnId,"0");
  assert.equal(analyze(payload,me,good).digest?.withinPostCallSla,false);
  assert.equal((await audit(800)).classifier,"FALLBACK");
  assert.equal((await classify(dataToLocal(),me)).classifier,"RULES");
  function dataToLocal(){return workflow.create.parse(input);}
});
