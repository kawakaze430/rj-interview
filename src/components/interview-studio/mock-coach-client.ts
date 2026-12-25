import type { MockCoachPayload } from "../../../core/ai/ai_mock_interview_coach_schema";

export type CoachSession = {
  id: string;
  version: number;
  payload_json: MockCoachPayload;
};

function sessionFrom(value: unknown): CoachSession {
  if (!value || typeof value !== "object") {
    throw new Error("The coach returned no session.");
  }
  const row = value as Partial<CoachSession>;
  if (typeof row.id !== "string" || !Number.isSafeInteger(row.version)
      || !row.payload_json || !Array.isArray(row.payload_json.checkpoints)
      || !Array.isArray(row.payload_json.compiledExecutionOrder)) {
    throw new Error("The coach returned an invalid session.");
  }
  return row as CoachSession;
}

export class CoachCreationError extends Error {
  constructor(message: string, readonly code?: string) { super(message); }
}

export async function readCoachCreation(
  response: Response,
  onAccepted: () => void,
): Promise<CoachSession> {
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new CoachCreationError(typeof body?.error?.message === "string"
      ? body.error.message : `Could not start the interview (HTTP ${response.status}).`, body?.error?.code);
  }
  if (!response.headers.get("content-type")?.toLowerCase().startsWith("text/event-stream")
      || !response.body) {
    throw new Error("The coach did not return a progress stream.");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      let boundary: RegExpExecArray | null;
      while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
        const frame = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary[0].length);
        const lines = frame.split(/\r?\n/);
        const event = lines.find((line) => line.startsWith("event:"))?.slice(6).trim();
        if (!event || !["progress", "completed", "error"].includes(event)) continue;
        const data = lines.filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).replace(/^ /, "")).join("\n");
        const result = JSON.parse(data);
        if (event === "completed") return sessionFrom(result?.record);
        if (event === "error") {
          throw new CoachCreationError(typeof result?.error?.message === "string"
            ? result.error.message : "Could not start the interview.", result?.error?.code);
        }
        if (result?.stage === "accepted") onAccepted();
      }
      if (done) throw new Error("The progress stream ended before the coach returned a session.");
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // An already failed stream cannot be canceled.
    } finally {
      reader.releaseLock();
    }
  }
}

export async function readCoachSession(response: Response): Promise<CoachSession> {
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(typeof body?.error?.message === "string"
      ? body.error.message : `Could not save the answer (HTTP ${response.status}).`);
  }
  return sessionFrom(body?.data);
}
