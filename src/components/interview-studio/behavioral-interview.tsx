"use client";

import { useRef, useState } from "react";
import type { BehavioralProbingPayload } from "../../../core/behavioral/behavioral_follow_up_probing_schema";
import type { CoreStateRow } from "../../../core/shared/production_kernel";

type Plan = CoreStateRow<BehavioralProbingPayload>;
const endpoint = "/api/v2/rj_interview/behavioral-follow-up-probing";

export function BehavioralInterview() {
  const [row,setRow] = useState<Plan>();
  const [questions,setQuestions] = useState<string[]>([]);
  const [answer,setAnswer] = useState("");
  const [competency,setCompetency] = useState("ownership");
  const [busy,setBusy] = useState(false);
  const [status,setStatus] = useState("Choose a competency and describe a situation.");
  const attempt = useRef<{input:string; key:string} | null>(null);

  async function submit() {
    const input = JSON.stringify({answer,competency});
    if (attempt.current?.input !== input) attempt.current = {input,key:crypto.randomUUID()};
    const key = attempt.current.key;
    setBusy(true);
    setStatus("Finding follow-up questions…");
    setQuestions([]);
    try {
      const response = await fetch(endpoint+"?stream=sse",{
        method:row ? "PATCH" : "POST",credentials:"same-origin",cache:"no-store",
        headers:{"Content-Type":"application/json","Idempotency-Key":key},
        body:JSON.stringify(row ? {schemaVersion:1,id:row.id,expectedVersion:row.version,candidateFollowUpAnswer:answer}
          : {schemaVersion:1,competency,sessionId:key,candidateAnswer:answer,candidateSignals:[]}),
      });
      if (!response.ok || !response.body) {
        setStatus([401,403].includes(response.status) ? "Sign in with workspace write access." : "Check the answer and retry.");
        return;
      }
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        buffer += part.value;
        const frames = buffer.split("\n\n");
        buffer = frames.pop() ?? "";
        for (const frame of frames) {
          const [event,body] = frame.split("\n");
          const data = JSON.parse(body.slice(6));
          if (event === "event: probing.question") setQuestions(old => [...old,data.question]);
          if (event === "event: probing.plan.failed") {
            setStatus(data.status === 409 ? "This plan changed. Reload the latest revision." : data.message);
            return;
          }
          if (event === "event: probing.plan.completed") {
            const saved: Plan = data.data;
            setRow(saved);
            setAnswer("");
            attempt.current = null;
            setStatus(saved.status === "DEGRADED" ? "Showing offline questions." :
              saved.payload_json.plan.rankedProbes.length ? "Reply to a follow-up below." : "No matching questions.");
            return;
          }
        }
      }
      setStatus("Connection interrupted. Reload or retry.");
    } catch { setStatus("Connection interrupted. Reload or retry."); }
    finally { setBusy(false); }
  }

  async function reload() {
    if (!row) return;
    setBusy(true);
    try {
      const res = await fetch(endpoint+"?id="+encodeURIComponent(row.id),{cache:"no-store"});
      if (!res.ok) { setRow(undefined); setQuestions([]); setStatus("Plan no longer available."); return; }
      const {data}: {data: Plan} = await res.json();
      setRow(data);
      setQuestions(data.payload_json.plan.rankedProbes.map(item => item.question));
      setStatus("Latest revision loaded. Review your draft before sending.");
    } catch { setStatus("Could not refresh. Try again."); }
    finally { setBusy(false); }
  }

  return <section className="mx-auto max-w-3xl space-y-3 p-6" aria-label="Behavioral interview">
    <h2 className="text-lg font-semibold">Behavioral interview {row && "· revision " + row.version}</h2>
    <label className="block">Competency
      <input className="ml-2 rounded border p-2" disabled={busy || !!row} maxLength={128}
        value={competency} onChange={e=>setCompetency(e.target.value)}/>
    </label>
    <p role="status">{status}</p>
    <ol className="list-decimal pl-5">{questions.map((question,i)=><li key={i}>{question}</li>)}</ol>
    <label className="block">Your answer
      <textarea className="block w-full rounded border p-3" rows={4} maxLength={16000}
        disabled={busy} value={answer} onChange={e=>setAnswer(e.target.value)}/>
    </label>
    <div className="flex gap-4">
      <button type="button" className="rounded bg-primary px-4 py-2 text-primary-foreground"
        disabled={busy || !competency.trim() || answer.trim().length < (row ? 1 : 10)} onClick={submit}>
        {row ? "Send reply" : "Start interview"}
      </button>
      {row && <><button type="button" disabled={busy} onClick={reload}>Reload</button>
        <button type="button" disabled={busy} onClick={()=>{
          setRow(undefined); setQuestions([]); setAnswer(""); attempt.current=null; setStatus("Ready for a new answer.");
        }}>New interview</button></>}
    </div>
  </section>;
}
