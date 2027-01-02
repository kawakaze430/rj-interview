import { DomainError } from "../shared/production_kernel";
import type { RubricEvaluationResult } from "./live_rubric_star_scoring_schema";
import type { RubricScoringProgress } from "./live_rubric_star_scoring_service";

export function streamRubricScoring(
  sessionId: string,
  execute: (
    onScored: (progress: RubricScoringProgress) => void,
  ) => Promise<RubricEvaluationResult>,
): Response {
  const encoder = new TextEncoder();
  let canceled = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (event: string, data: unknown) => {
        if (!canceled) {
          controller.enqueue(encoder.encode(
            `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
          ));
        }
      };

      send("progress", { stage: "validated", progress: 25, sessionId });
      void (async () => {
        try {
          const result = await execute((progress) => {
            send("progress", {
              stage: progress.degradedMode ? "fallback_scored" : "scored",
              progress: 75,
              ...progress,
            });
          });
          send("completed", {
            evaluation: result.row,
            replayed: result.replayed,
            degradedMode: result.degradedMode,
            cloudEvent: result.cloudEvent,
          });
        } catch (error) {
          const rateLimited = error instanceof DomainError && error.status === 429;
          const retryAfterSeconds = rateLimited && typeof error.details?.retryAfterSeconds === "number"
            ? error.details.retryAfterSeconds
            : undefined;
          if (error instanceof DomainError && error.code === "IDEMPOTENCY_CONFLICT") {
            send("error", { code: error.code, message: error.message });
          } else {
            send("error", {
              code: rateLimited ? "RATE_LIMIT_EXCEEDED" : "SCORING_FAILED",
              message: rateLimited
                ? "Per-tenant rate limit exceeded for live rubric scoring."
                : "Rubric scoring could not finish.",
              ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
            });
          }
        } finally {
          if (!canceled) controller.close();
        }
      })();
    },
    cancel() {
      // Stop writing frames, not an evaluation that may already be persisted.
      canceled = true;
    },
  });

  return new Response(body, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store, no-transform",
      "x-accel-buffering": "no",
    },
  });
}
