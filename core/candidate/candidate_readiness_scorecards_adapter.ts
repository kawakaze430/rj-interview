import { Worker } from "node:worker_threads";
import { computeSha256Hex, DomainError } from "../shared/production_kernel";
import {
  SCORECARD_CAPABILITIES,
  type CreateReadinessScorecardInput,
  type ReadinessScorecardPayload,
  type UpdateReadinessScorecardInput,
  type DimensionContribution,
  type ScorecardDimension,
} from "./candidate_readiness_scorecards_schema";

export const ALLOWED_SCORECARD_CAPABILITIES: ReadonlySet<string> = new Set(SCORECARD_CAPABILITIES);

// Only this fixed evaluator is executable. IPC accepts bounded numerical pairs.
const evaluator = `
  const { parentPort, workerData } = require("node:worker_threads");
  const { Script } = require("node:vm");
  const { values, timeout } = workerData;
  const cpu = process.threadCpuUsage();
  const started = performance.timeOrigin + performance.now();
  const calculate = new Script("(() => { const sum = values.reduce((a,b) => a+b[1],0); return values.map(([score,weight]) => [weight/sum,score*weight/sum]); })()");
  const result = calculate.runInNewContext({values}, {
    timeout, contextCodeGeneration:{strings:false,wasm:false}
  });
  const used = process.threadCpuUsage(cpu);
  parentPort.postMessage({result,started,cpu:(used.user+used.system)/1000,heap:process.memoryUsage().heapUsed});
`;
type Measurement = {result: [number,number][]; started:number; cpu:number; heap:number};
let active=0;

async function evaluate(input: CreateReadinessScorecardInput,degraded:boolean) {
  if (input.abiVersion !== "1.0.0") throw new DomainError("UNSUPPORTED_ABI","Use evaluator v1.",400);
  if (!input.capabilities.includes("score:compute") || !input.capabilities.includes("audit:hash") ||
      input.capabilities.some(c=>!ALLOWED_SCORECARD_CAPABILITIES.has(c))) {
    throw new DomainError("CAPABILITY_DENIED","Compute and audit capabilities required.",403);
  }
  const keys = input.dimensions.map(item=>item.key.toLowerCase());
  if (new Set(keys).size !== keys.length || !input.dimensions.some(item=>item.weight>0)) {
    throw new DomainError("INVALID_RUBRIC","Use unique dimensions with positive total weight.",400);
  }
  if (active>=8) throw new DomainError("BUSY","Scorecard capacity reached. Retry shortly.",429);
  const cpuQuotaMs = Math.min(input.cpuQuotaMs,degraded?100:1000);
  const memoryQuotaMb = Math.min(input.memoryQuotaMb,degraded?32:128);
  const started = performance.timeOrigin + performance.now();
  const worker = new Worker(evaluator,{
    eval:true,env:{},execArgv:[],
    workerData:{values:input.dimensions.map(d=>[d.score,d.weight]),timeout:cpuQuotaMs},
    resourceLimits:{maxYoungGenerationSizeMb:4,maxOldGenerationSizeMb:memoryQuotaMb-4,stackSizeMb:2},
  });
  active++;
  let timer:ReturnType<typeof setTimeout> | undefined;
  try {
    const measured=await new Promise<Measurement>((resolve,reject)=>{
      timer=setTimeout(()=>reject(new Error("Timeout")),cpuQuotaMs+1000);
      worker.once("message",resolve);
      worker.once("error",reject);
      worker.once("exit",()=>reject(new Error("Evaluator exited")));
    });
    if (measured.cpu>cpuQuotaMs || measured.heap>memoryQuotaMb*1048576) throw new Error("Quota exceeded");
    const dimensionBreakdown: DimensionContribution[]=input.dimensions.map((d:ScorecardDimension,index)=>({
      ...d,normalizedWeight:measured.result[index][0],weightedScore:measured.result[index][1],
    }));
    const score=Number(dimensionBreakdown.reduce((sum,d)=>sum+d.weightedScore,0).toFixed(2));
    const isolate={
      abiVersion:input.abiVersion,capabilities:[...new Set(input.capabilities)],cpuQuotaMs,memoryQuotaMb,
      coldStartMs:Math.max(0,measured.started-started),cpuUsedMs:measured.cpu,memoryUsedMb:measured.heap/1048576,
      quotaEnforced:true as const,execution:degraded?"restricted" as const:"worker" as const,
      abiDigest:computeSha256Hex({abi:input.abiVersion,evaluator,dimensions:input.dimensions,score}),
    };
    return {isolate,dimensionBreakdown,weightedReadinessScore:score};
  } catch {
    throw new DomainError("ISOLATE_LIMIT","Scorecard evaluation stopped. Review the quota.",422);
  } finally {
    clearTimeout(timer);
    try {await worker.terminate();} finally {active--;}
  }
}

export async function evaluateReadinessScorecard(input:CreateReadinessScorecardInput,degraded=false):Promise<ReadinessScorecardPayload>{
  const result=await evaluate(input,degraded);
  const score=result.weightedReadinessScore;
  return {
    ...result,candidateRef:input.candidateRef,roleTarget:input.roleTarget,abiVersion:input.abiVersion,
    dimensions:input.dimensions,hireBand:score>=85?"STRONG_YES":score>=70?"YES":score>=50?"MIXED":"NO",
    reviewerNotes:null,reviewerDecision:null,degradedMode:degraded,
    fallbackReason:degraded?"RESTRICTED_BUDGET":null,evaluatedAt:new Date().toISOString(),
  };
}

export async function updateReadinessScorecard(row:ReadinessScorecardPayload,input:UpdateReadinessScorecardInput,degraded=false) {
  const next=await evaluateReadinessScorecard({
    abiVersion:"1.0.0",candidateRef:row.candidateRef,roleTarget:row.roleTarget,dimensions:input.dimensions??row.dimensions,
    capabilities:row.isolate.capabilities,cpuQuotaMs:row.isolate.cpuQuotaMs,memoryQuotaMb:row.isolate.memoryQuotaMb,
  },degraded);
  return {...next,reviewerDecision:input.reviewerDecision??(input.dimensions?null:row.reviewerDecision),
    reviewerNotes:input.reviewerNotes??row.reviewerNotes};
}
