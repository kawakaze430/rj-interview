import assert from "node:assert/strict";
import test from "node:test";
import { listFilter } from "../core/candidate/candidate_readiness_scorecards_service";
import { GET } from "../src/app/api/v2/rj_interview/candidate-readiness-scorecards/route";
import { CreateReadinessScorecardSchema } from "../core/candidate/candidate_readiness_scorecards_schema";

test("R04-F08 rejects unknown versions, duplicate selectors and out-of-bounds pages",async () => {
  assert.equal(listFilter.safeParse({limit:"101"}).success,false);
  assert.equal(listFilter.safeParse({status:"ANY"}).success,false);
  assert.deepEqual(listFilter.parse({q:"  term  "}),{q:"term",limit:"50"});
  assert.equal(CreateReadinessScorecardSchema.safeParse({...sample,schemaVersion:2}).success,false);
  for (const query of ["workspace=no","workspace=a&workspace=b","status=PENDING&status=FAILED"]) {
    const res=await GET(new Request("https://local.example/api/v2/rj_interview/candidate-readiness-scorecards?"+query));
    assert.equal(res.status,400);
    assert.equal(res.headers.get("cache-control"),"no-store");
  }
});

import { evaluateReadinessScorecard } from "../core/candidate/candidate_readiness_scorecards_adapter";

const sample={candidateRef:"applicant-01",roleTarget:"Support",dimensions:[
  {key:"accuracy",label:"Accuracy",score:100,weight:0.75,evidenceRef:"answer:1"},
  {key:"speed",label:"Speed",score:60,weight:0.25,evidenceRef:"answer:2"},
]};
test("isolated v1 score reports contributions with evidence and rejects unsupported capabilities",async()=>{
  const input=CreateReadinessScorecardSchema.parse(sample);
  const result=await evaluateReadinessScorecard(input);
  assert.equal(result.weightedReadinessScore,90);
  assert.equal(result.dimensionBreakdown[1].evidenceRef,"answer:2");
  assert.equal(result.dimensionBreakdown[0].weightedScore,75);
  assert.ok(result.isolate.memoryUsedMb>0);
  assert.equal(CreateReadinessScorecardSchema.safeParse({...sample,abiVersion:"2"}).success,false);
  await assert.rejects(evaluateReadinessScorecard({...input,capabilities:["rubric:read"]}),/capabilities/);
  await assert.rejects(evaluateReadinessScorecard({...input,dimensions:[input.dimensions[0],input.dimensions[0]]}),/unique/);
});
