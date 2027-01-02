"use client";

import { useRef, useState, type FormEvent } from "react";
import { CoachCreationError, readCoachCreation, readCoachSession, type CoachSession } from "./mock-coach-client";

import { MOCK_COACH_SCHEMA_VERSION } from "../../../core/ai/ai_mock_interview_coach_contract";

const endpoint = "/api/v2/rj_interview/ai-mock-interview-coach";
const field = "rounded border border-border bg-background px-3 py-2";
const button = "rounded bg-primary px-4 py-2 font-medium text-primary-foreground disabled:opacity-50";

export function MockCoachPanel() {
  const [session, setSession] = useState<CoachSession | null>(null);
  const [turn, setTurn] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const pending = useRef(false);
  const retry = useRef<{ body: string; key: string } | null>(null);
  const checkpoints = session?.payload_json.checkpoints ?? [];
  const latest = checkpoints.at(-1);
  const previous = checkpoints.at(-2);
  const finished = session?.payload_json.completed ?? Boolean(latest?.candidateTurn && previous?.stageId === latest.stageId
    && latest.stageId === session?.payload_json.compiledExecutionOrder.at(-1));

  async function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    const form = new FormData(event.currentTarget);
    const body = JSON.stringify({
      schemaVersion: MOCK_COACH_SCHEMA_VERSION,
      candidateName: String(form.get("candidate") ?? "").trim(),
      targetRole: String(form.get("role") ?? "").trim(),
      difficulty: form.get("difficulty"),
      stages: [
        { id: "intro", stageType: "intro", promptTemplate: "Introduce yourself and explain how your experience fits this role." },
        { id: "example", stageType: "behavioral", dependsOn: ["intro"], promptTemplate: "Describe a relevant challenge, the action you took, and the outcome." },
        { id: "reflection", stageType: "wrap_up", dependsOn: ["example"], promptTemplate: "What would you do differently next time, and why?" },
      ],
    });
    pending.current = true;
    setBusy(true);
    setError("");
    setStatus("Starting interview…");
    try {
      if (retry.current?.body !== body) {
        retry.current = { body, key: crypto.randomUUID() };
      }
      const response = await fetch(endpoint, {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json", Accept: "text/event-stream", "Idempotency-Key": retry.current.key },
        body,
      });
      setSession(await readCoachCreation(response, () => setStatus("Preparing questions…")));
      retry.current = null;
      setStatus("Interview ready.");
    } catch (failure) {
      // A terminal job is no longer retryable; the next explicit Start click gets a fresh key.
      if (failure instanceof CoachCreationError && failure.code === "COACH_JOB_FAILED") retry.current = null;
      setError(failure instanceof Error ? failure.message : "Could not start the interview.");
      setStatus("");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  async function answer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const candidateTurn = turn.trim();
    if (pending.current || !session || !candidateTurn || finished) return;
    pending.current = true;
    setBusy(true);
    setError("");
    setStatus("Saving answer…");
    try {
      const response = await fetch(endpoint, {
        method: "PATCH", credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ schemaVersion: MOCK_COACH_SCHEMA_VERSION, id: session.id, expectedVersion: session.version, candidateTurn }),
      });
      if (response.status === 409) {
        const current = await fetch(`${endpoint}?id=${encodeURIComponent(session.id)}`, {
          credentials: "include", cache: "no-store",
        });
        setSession(await readCoachSession(current));
        setError("The interview changed elsewhere. Review the latest question before submitting your saved draft.");
        setStatus("");
        return;
      }
      setSession(await readCoachSession(response));
      setTurn("");
      setStatus("Answer saved.");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not save the answer.");
      setStatus("");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="mock-coach-title" className="mx-auto my-6 max-w-5xl space-y-4 rounded-xl border border-border p-5">
      <h2 id="mock-coach-title" className="text-xl font-semibold">AI Mock Interview Coach</h2>
      <p className="text-sm text-muted-foreground">Practice a structured interview and review your checkpoints.</p>
      <p role="status" aria-live="polite">{status}</p>
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {!session ? (
        <form onSubmit={start} className="space-y-3">
          <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-3">
            <label className="grid gap-1">Candidate name<input className={field} name="candidate" required maxLength={120} /></label>
            <label className="grid gap-1">Target role<input className={field} name="role" required minLength={2} maxLength={120} /></label>
            <label className="grid gap-1">Difficulty
              <select className={field} name="difficulty" defaultValue="mid">
                <option value="junior">Junior</option><option value="mid">Mid-level</option>
                <option value="senior">Senior</option><option value="staff">Staff</option>
              </select>
            </label>
          </fieldset>
          <button type="submit" disabled={busy} className={button}>Start interview</button>
        </form>
      ) : (
        <div className="space-y-4">
          <div>
            <h3 className="font-semibold">{session.payload_json.targetRole}</h3>
            <p>{finished ? "Interview complete. Review your checkpoint history below." : latest?.coachPrompt}</p>
            {session.payload_json.degradedMode && <p role="status">Deterministic fallback is active.</p>}
          </div>
          {finished ? (
            <button type="button" className={button} onClick={() => {
              setSession(null);
              setTurn("");
              setError("");
              setStatus("");
            }}>Start another interview</button>
          ) : <form onSubmit={answer} className="space-y-2">
            <label className="grid gap-1">Your answer
              <textarea className={field} value={turn} onChange={(event) => setTurn(event.target.value)} rows={4} maxLength={4000} required disabled={busy} />
            </label>
            <button type="submit" disabled={busy || !turn.trim()} className={button}>Save answer</button>
          </form>}
          <details>
            <summary>Checkpoint history ({checkpoints.length})</summary>
            <ol className="mt-2 list-decimal space-y-2 pl-5">
              {checkpoints.map((point) => (
                <li key={point.stepIndex}>
                  <p>{point.answeredPrompt ?? point.coachPrompt}</p>
                  {point.candidateTurn && <p>Saved answer: {point.candidateTurn}</p>}
                  {point.candidateTurn && <p>Guidance score: {point.guidanceScore}</p>}
                </li>
              ))}
            </ol>
          </details>
        </div>
      )}
    </section>
  );
}
