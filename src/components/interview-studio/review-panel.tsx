"use client";

import { CohortComparison } from "./cohort-comparison";
import React, { useCallback, useEffect, useRef, useState } from "react";
import type { StudioRecordSummary } from "./interactive-studio-console";

import { CompetencyRadar } from "./competency-radar";

type Spec = { label: string; type?: "number" | "json" | "lines" | "check" | "text"; hint?: string; optional?: boolean; choices?: string[] };
type Fields = Record<string, Spec>;
export interface ReviewForm {
  description: string;
  refreshSeconds?: number;
  committee?: boolean;
  fields: Fields;
  actions: { label: string; fields: Fields; action?: string }[];
}
type Row = StudioRecordSummary & { title: string };

function Inputs({ fields }: { fields: Fields }) {
  const style = "mt-1 block w-full rounded border bg-background p-2 text-sm";
  return Object.entries(fields).map(([name, spec]) => {
    const props = { name, required: !spec.optional, "aria-label": spec.label, className: style };
    return <label key={name} className="block text-sm font-medium">
      {spec.label}{spec.optional && " (optional)"}
      {spec.type === "check" ? <input name={name} aria-label={spec.label} type="checkbox" className="ml-2" /> :
        spec.choices ? <select {...props}>{spec.choices.map(value => <option key={value}>{value}</option>)}</select> :
        spec.type && spec.type !== "number" ? <textarea {...props} rows={spec.type === "json" ? 5 : 3} placeholder={spec.hint} /> :
        <input {...props} type={spec.type ?? "text"} step={spec.type === "number" ? "any" : undefined} placeholder={spec.hint} />}
      {spec.hint && <span className="block break-words text-xs font-normal text-muted-foreground">{spec.hint}</span>}
    </label>;
  });
}
function values(form: HTMLFormElement, fields: Fields) {
  const data = new FormData(form);
  const result: Record<string, unknown> = {};
  for (const [key, spec] of Object.entries(fields)) {
    const input = String(data.get(key) ?? "").trim();
    if (spec.type === "check") result[key] = data.has(key);
    else if (input) {
      if (spec.type === "json") {
        try { result[key] = JSON.parse(input); } catch { throw new Error("Check JSON in " + spec.label + "."); }
      } else if (spec.type === "number") result[key] = Number(input);
      else if (spec.type === "lines") result[key] = input.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
      else result[key] = input;
    }
  }
  return result;
}

interface EvidenceRound {
  id: string;
  loopId: string;
  submissions: Record<string, { rating: number; evidenceQuotes: string[] }>;
}

function CommitteeEvidence({ rounds, endpoint, room, workspace }: {
  rounds: EvidenceRound[]; endpoint: string; room: string; workspace: string;
}) {
  return <section aria-label="Committee evidence" className="space-y-4">
    {rounds.map(round => <article key={round.id}>
      <h3 className="font-semibold">{round.loopId}</h3>
      {Object.entries(round.submissions).map(([person, entry]) => <div key={person}>
        <p>{person} · {entry.rating}/5</p>
        {entry.evidenceQuotes.map((quote, i) => {
          const args = new URLSearchParams({ room, round: round.id, person, index: String(i) });
          if (workspace) args.set("workspace",workspace);
          return quote.startsWith("video:") ? <video key={i} controls preload="none" aria-label="Interview evidence"
            src={endpoint + "/clip?" + args} /> : <blockquote key={i} className="whitespace-pre-wrap break-words">{quote}</blockquote>;
        })}
      </div>)}
    </article>)}
  </section>;
}

export function ReviewPanel({ endpoint, config }: { endpoint: string; config: ReviewForm }) {
  const [workspace, setWorkspace] = useState("");
  const [search, setSearch] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const retry = useRef<{ body: string; key: string } | null>(null);
  const refresh = useCallback(async (body?: string, patch = false, seal = false) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError("");
    setMessage("");
    const params = new URLSearchParams();
    if (workspace) params.set("workspace", workspace);
    async function send(method: string, data?: string) {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (data && method === "POST") {
        if (retry.current?.body !== data) retry.current = { body: data, key: crypto.randomUUID() };
        headers["Idempotency-Key"] = retry.current.key;
      }
      const response = await fetch(endpoint + "?" + params, {
        signal: controller.signal, method, body: data, headers, cache: "no-store", credentials: "same-origin",
      });
      const json = await response.json().catch(() => null);
      if (!response.ok || !json?.data) throw new Error(json?.error?.message ??
        (response.status === 401 ? "Sign in again." : "Service unavailable. Retry when connected."));
      return json;
    }
    try {
      if (body) {
        const saved = await send(seal ? "PUT" : patch ? "PATCH" : "POST", body);
        if (controller.signal.aborted) return;
        setMessage(seal ? "Plan sealed. Return at the cutoff to open the packet." : saved.replayed ? "Existing record restored." : "Saved revision " + saved.data.version + ".");
        if (!patch) retry.current = null;
      }
      if (search.trim()) params.set("q", search.trim());
      const result = await send("GET");
      if (!controller.signal.aborted) setRows(result.data);
    } catch (e) {
      if (!controller.signal.aborted) {
        setRows([]);
        setError(e instanceof Error ? e.message : "Request failed. Retry.");
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }, [endpoint, workspace, search]);
  useEffect(() => {
    setRows([]);
    const timer = setTimeout(() => void refresh(), 250);
    const reset = () => { if (!document.hidden) { setRows([]); void refresh(); } };
    window.addEventListener("focus", reset);
    return () => { clearTimeout(timer); request.current?.abort(); window.removeEventListener("focus", reset); };
  }, [refresh]);
  useEffect(() => {
    if (!config.refreshSeconds || busy || error) return;
    const timer = setInterval(() => {
      if (!document.hidden && !document.activeElement?.closest("form")) void refresh();
    }, config.refreshSeconds * 1000);
    return () => clearInterval(timer);
  }, [busy, error, refresh, config.refreshSeconds]);
  function submit(e: React.FormEvent<HTMLFormElement>, fields: Fields, row?: Row, action?: string) {
    e.preventDefault();
    try {
      const body = { ...values(e.currentTarget, fields), ...(row ? { id: row.id, expectedVersion: row.version } : {}),
        ...(action ? { action } : {}) };
      const seal = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "seal";
      void refresh(JSON.stringify(body), !!row, seal);
    } catch (e) { setError(e instanceof Error ? e.message : "Check the form."); }
  }
  const button = "rounded-md border px-3 py-2 text-sm font-medium hover:bg-muted disabled:opacity-50";
  return <section aria-label="Review workspace" className="space-y-4 rounded-lg border bg-card p-4">
    <p className="text-sm">{config.description}</p>
    <div className="flex flex-wrap gap-3">
      <input className="rounded border p-2" aria-label="Workspace ID" placeholder="Workspace ID if you have several" value={workspace}
        onChange={e => { retry.current = null; setWorkspace(e.target.value.trim()); }} disabled={busy} />
      <input className="rounded border p-2" aria-label="Search titles" placeholder="Search titles" value={search}
        onChange={e => setSearch(e.target.value)} disabled={busy} />
      <button type="button" className={button} onClick={() => void refresh()} disabled={busy}>Reload records</button>
    </div>
    <p role="status" className="text-sm">{busy ? "Working…" : message || (!error && !rows.length ? "No records yet." : "")}</p>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {endpoint.endsWith("/longitudinal-talent-graph-outcome-calibration") &&
      <CohortComparison key={workspace} endpoint={endpoint} workspace={workspace}/>}
    <div className="grid gap-6 md:grid-cols-2">
      <form key={workspace} className="space-y-3" aria-label="New record" onSubmit={e => submit(e, config.fields)}>
        <Inputs fields={config.fields} />
        {config.committee && <button value="seal" className={button} disabled={busy}>Seal meeting schedule</button>}
        <button className={button} disabled={busy}>{config.committee ? "Open committee" : "Create record"}</button>
      </form>
      <div className="min-w-0 space-y-3">{rows.map(row => <details key={row.id} className="rounded-md border p-3">
        <summary className="cursor-pointer break-words">{row.title} · {row.status} · v{row.version}</summary>
        <code className="break-all text-xs">{row.id}</code>
        {endpoint.endsWith("/interviewer-training-shadow-calibration-mode") &&
          typeof row.payload_json.next === "object" && row.payload_json.next !== null &&
          "id" in row.payload_json.next && typeof row.payload_json.next.id === "string" &&
          <video controls preload="none" aria-label="Anonymized calibration recording"
            src={endpoint + "/playback?" + new URLSearchParams({ id: row.id, mock: row.payload_json.next.id,
              ...(workspace ? { workspace } : {}) })} />}
        {Array.isArray(row.payload_json.comparisons) && <table className="my-2 w-full text-sm">
          <caption>Evidence and target by competency
            <CompetencyRadar axes={row.payload_json.comparisons} />
          </caption>
          <thead><tr><th>Skill</th><th>Observed</th><th>Target</th></tr></thead>
          <tbody>{row.payload_json.comparisons.map((c,index) => <tr key={c.skill}>
            <th scope="row">{index+1}. {c.skill}</th>
            <td>{c.score == null ? c.issue : <><meter max={c.max} value={c.score} /> {c.score}</>}</td>
            <td><meter max={c.max} value={c.bar} /> {c.bar}</td>
          </tr>)}</tbody>
        </table>}
        {config.committee && typeof row.payload_json.synthesis === "object" && row.payload_json.synthesis !== null &&
          "summary" in row.payload_json.synthesis && typeof row.payload_json.synthesis.summary === "string" &&
          <p aria-live="polite">{row.payload_json.synthesis.summary}</p>}
        {config.committee && Array.isArray(row.payload_json.rounds) &&
          <CommitteeEvidence rounds={row.payload_json.rounds} endpoint={endpoint} workspace={workspace} room={row.id} />}
        <pre className="my-2 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded bg-muted p-3 text-xs">
          {JSON.stringify(row.payload_json, null, 2)}
        </pre>
        {config.actions.map(op => <form key={op.label + row.version} className="space-y-2 border-t py-3"
          onSubmit={e => submit(e, op.fields, row, op.action)}>
          <Inputs fields={op.fields} />
          <button className={button} disabled={busy}>{op.label}</button>
        </form>)}
      </details>)}</div>
    </div>
  </section>;
}
