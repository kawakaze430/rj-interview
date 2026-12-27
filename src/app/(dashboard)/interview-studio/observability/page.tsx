import { Batch3StudioClient } from "@/components/interview-studio/batch3-studio-client";

export const metadata = {
  title: "Observability, MCP & CI | RJ Interview",
  description:
    "Production CRUD console for R04-F11 through R04-F15 telemetry, MCP, CloudEvents, hybrid search, and CI snapshots.",
};

export default function ObservabilityStudioPage() {
  return <Batch3StudioClient />;
}
