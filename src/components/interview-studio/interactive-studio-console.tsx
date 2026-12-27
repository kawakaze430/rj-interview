"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ReviewPanel, type ReviewForm } from "./review-panel";
import Link from "next/link";
import { usePathname } from "next/navigation";

export interface StudioRecordSummary {
  id: string;
  status: string;
  version: number;
  updated_at: string;
  created_at?: string;
  audit_checksum?: string;
  payload_json: Record<string, unknown>;
}

export interface StudioFeatureConfig {
  id: string;
  label: string;
  endpoint: string;
  review?: ReviewForm;
  sampleBody: Record<string, unknown>;
  defaultReviewerNotes?: string;
  patchBody?: (
    row: StudioRecordSummary,
    notes: string,
    simulateDegraded: boolean,
  ) => Record<string, unknown>;
}

export interface InteractiveStudioConsoleProps {
  title: string;
  subtitle: string;
  batchLabel: string;
  features: readonly StudioFeatureConfig[];
}

export const STUDIO_HUB_ROUTES = [
  { label: "Core (F01-F05)", href: "/interview-studio" },
  { label: "Assessments (F06-F10)", href: "/interview-studio/assessment-tools" },
  { label: "Observability (F11-F15)", href: "/interview-studio/observability" },
  { label: "Platform (F16-F20)", href: "/interview-studio/enterprise" },
  { label: "Growth (F21-F25)", href: "/interview-studio/growth" },
  { label: "Integrations (F26-F30)", href: "/interview-studio/integrations" },
  { label: "Ecosystem (F31-F35)", href: "/interview-studio/platform" },
  { label: "Enterprise (F36-F40)", href: "/interview-studio/ecosystem" },
  { label: "Assessment Ops (F41-F45)", href: "/interview-studio/assessments" },
  { label: "Enablement (F46-F50)", href: "/interview-studio/labs" },
  { label: "Governance (F51-F55)", href: "/interview-studio/governance" },
  { label: "Outcomes (F56-F60)", href: "/interview-studio/outcomes" },
  { label: "Calibration (F61-F65)", href: "/interview-studio/enablement" },
  { label: "Adaptive assessments (F66-F70)", href: "/interview-studio/assessment-ops" },
  { label: "Trust & Voice (F71-F75)", href: "/interview-studio/trust-voice" },
  { label: "Mobility & AI (F76-F80)", href: "/interview-studio/mobility-ai" },
] as const;

const STATUS_FILTERS = ["ALL", "COMPLETED", "DEGRADED", "PENDING", "RUNNING", "FAILED"] as const;

function extractRecords(json: Record<string, unknown>): StudioRecordSummary[] {
  const candidates = [json.data, json.items, json.jobs, json.records, json.sessions];
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) {
      return candidate as StudioRecordSummary[];
    }
  }
  return [];
}

function extractErrorMessage(json: unknown, fallbackStatus: number): string {
  if (json && typeof json === "object") {
    const obj = json as { error?: string | { message?: string; code?: string } };
    if (typeof obj.error === "string") return obj.error;
    if (obj.error && typeof obj.error === "object") {
      return obj.error.message ?? obj.error.code ?? `HTTP ${fallbackStatus}`;
    }
  }
  return `HTTP ${fallbackStatus}`;
}

function buildAuthHeaders(apiKey: string, extra: Record<string, string> = {}): Record<string, string> {
  const headers: Record<string, string> = { ...extra };
  const trimmed = apiKey.trim();
  if (trimmed) {
    headers["Authorization"] = trimmed.startsWith("Bearer ") ? trimmed : `Bearer ${trimmed}`;
  }
  return headers;
}

function downloadBlob(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

type Activity = Pick<StudioRecordSummary, "id" | "status" | "version" | "updated_at">;

function PersonalActivity({ feature }: { feature: string }) {
  const [rows, setRows] = useState<Activity[] | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => current.current?.abort(), []);
  async function refresh() {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    setBusy(true);
    setRows(null);
    setMessage("");
    try {
      const response = await fetch("/api/v2/rj_interview/studio-activity?feature=" + encodeURIComponent(feature), {
        signal: controller.signal, cache: "no-store", credentials: "same-origin",
      });
      const data = await response.json();
      if (!response.ok) throw new Error(extractErrorMessage(data, response.status));
      if (!Array.isArray(data.items)) throw new Error("Unexpected activity response.");
      if (!controller.signal.aborted) setRows(data.items);
    } catch (error) {
      if (!controller.signal.aborted) setMessage(error instanceof Error ? error.message : "Activity unavailable.");
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return (
    <section aria-label="My activity" className="rounded-lg border bg-card p-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-medium">My activity · {feature}</h2>
          <p className="text-xs text-muted-foreground">Your latest 50 records in this workspace. Only status and revision details are shown.</p>
        </div>
        <button type="button" className="rounded-md border px-3 py-2 hover:bg-muted" onClick={refresh} disabled={busy}>
          {busy ? "Loading activity…" : "View my activity"}
        </button>
      </div>
      <div aria-live="polite">
        {message && <p className="mt-2 text-destructive">{message}</p>}
        {rows?.length === 0 && <p className="mt-2">You have no activity for this feature yet.</p>}
        {rows && <ul className="mt-2 max-h-64 divide-y overflow-auto">
          {rows.map(row => (
            <li key={row.id} className="flex flex-wrap justify-between gap-2 py-2">
              <code className="break-all">{row.id}</code>
              <span>{row.status} · v{row.version} · <time dateTime={row.updated_at}>{new Date(row.updated_at).toLocaleString()}</time></span>
            </li>
          ))}
        </ul>}
      </div>
    </section>
  );
}

export function InteractiveStudioConsole({
  title,
  subtitle,
  batchLabel,
  features,
}: InteractiveStudioConsoleProps) {
  const pathname = usePathname();
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [apiKey, setApiKey] = useState("");
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const [payloadText, setPayloadText] = useState(() =>
    JSON.stringify(features[0]?.sampleBody ?? {}, null, 2),
  );
  const [payloadError, setPayloadError] = useState<string | null>(null);
  const [reviewerNotes, setReviewerNotes] = useState(
    features[0]?.defaultReviewerNotes ?? "Production audit verified",
  );
  const [simulateDegraded, setSimulateDegraded] = useState(false);
  const [statusFilter, setStatusFilter] = useState<(typeof STATUS_FILTERS)[number]>("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [records, setRecords] = useState<StudioRecordSummary[]>([]);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState("");
  const [loading, setLoading] = useState(false);

  const [available, setAvailable] = useState(false);
  const [writing, setWriting] = useState(false);
  const activeLoad = useRef<AbortController | null>(null);
  const retry = useRef<{ body: string; key: string } | null>(null);
  const feature = features[selectedIndex] ?? features[0];

  useEffect(() => {
    setPayloadText(JSON.stringify(feature.sampleBody, null, 2));
    setPayloadError(null);
    setReviewerNotes(feature.defaultReviewerNotes ?? "Production audit verified");
    setExpandedId(null);
  }, [feature]);

  const loadRecords = useCallback(async () => {
    activeLoad.current?.abort();
    const controller = new AbortController();
    activeLoad.current = controller;
    setRecords([]);
    setAvailable(false);
    setLoading(true);
    setStatusMessage("");
    try {
      const params = new URLSearchParams({ limit: "50" });
      if (statusFilter !== "ALL") params.set("status", statusFilter);
      if (searchQuery.trim()) params.set("q", searchQuery.trim());
      const res = await fetch(`${feature.endpoint}?${params.toString()}`, {
        signal: controller.signal,
        headers: buildAuthHeaders(apiKey),
        credentials: "include",
        cache: "no-store",
      });
      const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (controller.signal.aborted) return;
      if (res.status === 404) {
        setStatusMessage("This feature is not installed yet. You can still view your personal activity.");
        return;
      }
      if (!res.ok) {
        setStatusMessage(`Load failed: ${extractErrorMessage(json, res.status)}`);
        setRecords([]);
        return;
      }
      if (![json.data, json.items, json.jobs, json.records, json.sessions].some(Array.isArray)) {
        setStatusMessage("The feature returned an invalid record list.");
        return;
      }
      setAvailable(true);
      const list = extractRecords(json);
      setRecords(list);
      setStatusMessage(`Loaded ${list.length} record${list.length === 1 ? "" : "s"} from ${feature.id}.`);
    } catch (err) {
      if (controller.signal.aborted) return;
      setStatusMessage(`Network error: ${err instanceof Error ? err.message : "unknown"}`);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [apiKey, feature.endpoint, feature.id, searchQuery, statusFilter]);

  useEffect(() => {
    setRecords([]);
    setAvailable(false);
    if (feature.review) return;
    const timer = setTimeout(() => void loadRecords(), 250);
    return () => {
      clearTimeout(timer);
      activeLoad.current?.abort();
    };
  }, [loadRecords, feature.review]);

  const filteredRecords = useMemo(() => {
    return records.filter((row) => {
      if (statusFilter !== "ALL" && row.status !== statusFilter) return false;
      if (!searchQuery.trim()) return true;
      const needle = searchQuery.trim().toLowerCase();
      return (
        row.id.toLowerCase().includes(needle) ||
        row.status.toLowerCase().includes(needle) ||
        JSON.stringify(row.payload_json).toLowerCase().includes(needle)
      );
    });
  }, [records, searchQuery, statusFilter]);

  const handleCreate = async () => {
    let parsed: Record<string, unknown>;
    try {
      const candidate = JSON.parse(payloadText) as unknown;
      if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
        setPayloadError("Payload must be a JSON object.");
        return;
      }
      parsed = { ...(candidate as Record<string, unknown>) };
      if (simulateDegraded && parsed.simulateDegraded === undefined) {
        parsed.simulateDegraded = true;
      }
      setPayloadError(null);
    } catch (err) {
      setPayloadError(err instanceof Error ? err.message : "Invalid JSON payload");
      return;
    }

    setWriting(true);
    setStatusMessage("");
    try {
      const body = JSON.stringify(parsed);
      if (retry.current?.body !== body) retry.current = { body, key: crypto.randomUUID() };
      const extraHeaders: Record<string, string> = {
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey.trim() || retry.current.key,
      };
      const res = await fetch(feature.endpoint, {
        method: "POST",
        headers: buildAuthHeaders(apiKey, extraHeaders),
        credentials: "include",
        body,
      });
      const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) {
        setStatusMessage(`Create failed: ${extractErrorMessage(json, res.status)}`);
        return;
      }
      retry.current = null;
      setStatusMessage(
        res.status === 200
          ? `Idempotent replay returned existing ${feature.id} record (HTTP 200).`
          : `Created ${feature.id} record (HTTP ${res.status}).`,
      );
      await loadRecords();
    } catch (err) {
      setStatusMessage(`Create error: ${err instanceof Error ? err.message : "unknown"}`);
    } finally {
      setWriting(false);
    }
  };

  const handleUpdate = async (row: StudioRecordSummary) => {
    setWriting(true);
    setStatusMessage("");
    try {
      const body = feature.patchBody
        ? feature.patchBody(row, reviewerNotes, simulateDegraded)
        : {
            id: row.id,
            expectedVersion: row.version,
            reviewerNotes,
            simulateDegraded,
          };
      const res = await fetch(feature.endpoint, {
        method: "PATCH",
        headers: buildAuthHeaders(apiKey, { "Content-Type": "application/json" }),
        credentials: "include",
        body: JSON.stringify(body),
      });
      const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) {
        setStatusMessage(`Update failed: ${extractErrorMessage(json, res.status)}`);
        return;
      }
      setStatusMessage(`Updated ${row.id} (v${row.version} → v${row.version + 1}).`);
      await loadRecords();
    } catch (err) {
      setStatusMessage(`Update error: ${err instanceof Error ? err.message : "unknown"}`);
    } finally {
      setWriting(false);
    }
  };

  const handleDelete = async (row: StudioRecordSummary) => {
    if (
      typeof window !== "undefined" &&
      !window.confirm(`Delete ${feature.id} record ${row.id}?`)
    ) {
      return;
    }
    setWriting(true);
    setStatusMessage("");
    try {
      const res = await fetch(`${feature.endpoint}?id=${encodeURIComponent(row.id)}`, {
        method: "DELETE",
        headers: buildAuthHeaders(apiKey),
        credentials: "include",
      });
      const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) {
        setStatusMessage(`Delete failed: ${extractErrorMessage(json, res.status)}`);
        return;
      }
      setStatusMessage(`Deleted ${row.id}.`);
      await loadRecords();
    } catch (err) {
      setStatusMessage(`Delete error: ${err instanceof Error ? err.message : "unknown"}`);
    } finally {
      setWriting(false);
    }
  };

  const handleExportJson = () => {
    downloadBlob(
      `${feature.id.toLowerCase()}-records.json`,
      JSON.stringify(filteredRecords, null, 2),
      "application/json",
    );
  };

  const handleExportCsv = () => {
    const header = ["id", "status", "version", "updated_at", "audit_checksum", "payload_json"];
    const escapeCell = (val: unknown) =>
      `"${String(val ?? "").replace(/"/g, '""')}"`;
    const rows = filteredRecords.map((row) =>
      [
        row.id,
        row.status,
        row.version,
        row.updated_at,
        row.audit_checksum ?? "",
        JSON.stringify(row.payload_json),
      ]
        .map(escapeCell)
        .join(","),
    );
    downloadBlob(
      `${feature.id.toLowerCase()}-records.csv`,
      [header.join(","), ...rows].join("\n"),
      "text/csv;charset=utf-8",
    );
  };

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-6">
      <div className="space-y-3 border-b pb-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <span className="inline-block rounded bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-700">
              {batchLabel}
            </span>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight">{title}</h1>
            <p className="text-sm text-muted-foreground">{subtitle}</p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleExportJson}
              disabled={filteredRecords.length === 0}
              className="rounded border px-3 py-1.5 text-xs font-medium hover:bg-muted disabled:opacity-50"
            >
              Export JSON
            </button>
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={filteredRecords.length === 0}
              className="rounded border px-3 py-1.5 text-xs font-medium hover:bg-muted disabled:opacity-50"
            >
              Export CSV
            </button>
          </div>
        </div>

        <nav aria-label="Interview Studio modules" className="flex flex-wrap gap-1.5">
          {STUDIO_HUB_ROUTES.map((item) => {
            const active = pathname === item.href;
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                  active
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground"
                }`}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>
      </div>

      <div className="flex flex-wrap gap-2">
        {features.map((item, idx) => (
          <button
            key={item.id}
            type="button"
            disabled={writing}
            onClick={() => {
              if (idx === selectedIndex) return;
              activeLoad.current?.abort();
              retry.current = null;
              setRecords([]);
              setAvailable(false);
              setIdempotencyKey("");
              setSelectedIndex(idx);
            }}
            className={`rounded-md border px-3 py-1.5 text-sm font-medium transition-colors ${
              idx === selectedIndex
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border bg-background text-foreground hover:bg-muted"
            }`}
          >
            {item.id}: {item.label}
          </button>
        ))}
      </div>

      {feature.review ? <ReviewPanel key={feature.id} config={feature.review} endpoint={feature.endpoint} /> : <>
      {!apiKey.trim() && <PersonalActivity key={feature.id} feature={feature.id} />}

      <div className="grid gap-4 rounded-lg border bg-card p-4 md:grid-cols-2">
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <label htmlFor="studio-payload-editor" className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Request Payload JSON ({feature.id})
            </label>
            <button
              type="button"
              onClick={() => {
                setPayloadText(JSON.stringify(feature.sampleBody, null, 2));
                setPayloadError(null);
              }}
              className="text-xs text-primary hover:underline"
            >
              Reset template
            </button>
          </div>
          <textarea
            id="studio-payload-editor"
            value={payloadText}
            onChange={(e) => setPayloadText(e.target.value)}
            rows={11}
            spellCheck={false}
            className="w-full rounded-md border bg-background p-2.5 font-mono text-xs leading-relaxed"
          />
          {payloadError && (
            <p className="text-xs font-medium text-destructive">{payloadError}</p>
          )}
        </div>

        <div className="space-y-3">
          <div>
            <label htmlFor="studio-api-key" className="block text-xs font-medium text-muted-foreground">
              Optional Bearer API Key (dlv_...) — leave blank to use active session cookie
            </label>
            <input
              id="studio-api-key"
              type="password"
              value={apiKey}
              disabled={writing}
              onChange={(e) => {
                activeLoad.current?.abort();
                retry.current = null;
                setRecords([]);
                setAvailable(false);
                setIdempotencyKey("");
                setApiKey(e.target.value);
              }}
              placeholder="dlv_..."
              className="mt-1 w-full rounded-md border bg-background px-3 py-1.5 text-sm"
            />
          </div>

          <div>
            <label htmlFor="studio-idempotency-key" className="block text-xs font-medium text-muted-foreground">
              Optional Idempotency-Key (auto-generated if blank)
            </label>
            <input
              id="studio-idempotency-key"
              type="text"
              value={idempotencyKey}
              onChange={(e) => setIdempotencyKey(e.target.value)}
              placeholder={`${feature.id.toLowerCase()}-run-001`}
              className="mt-1 w-full rounded-md border bg-background px-3 py-1.5 text-sm"
            />
          </div>

          <div>
            <label htmlFor="studio-reviewer-notes" className="block text-xs font-medium text-muted-foreground">
              Reviewer Notes (used on PATCH updates)
            </label>
            <input
              id="studio-reviewer-notes"
              type="text"
              value={reviewerNotes}
              onChange={(e) => setReviewerNotes(e.target.value)}
              className="mt-1 w-full rounded-md border bg-background px-3 py-1.5 text-sm"
            />
          </div>

          <label className="flex items-center gap-2 text-xs font-medium">
            <input
              type="checkbox"
              checked={simulateDegraded}
              onChange={(e) => setSimulateDegraded(e.target.checked)}
              className="h-4 w-4 rounded border"
            />
            Simulate degraded mode / fallback path
          </label>

          <div className="flex flex-wrap gap-2 pt-2">
            <button
              type="button"
              onClick={handleCreate}
              disabled={loading || writing || !available}
              className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
            >
              {loading || writing ? "Working..." : `Submit ${feature.id}`}
            </button>
            <button
              type="button"
              onClick={loadRecords}
              disabled={loading || writing}
              className="rounded-md border px-4 py-2 text-sm font-medium hover:bg-muted disabled:opacity-50"
            >
              Refresh
            </button>
          </div>

          {statusMessage && (
            <p className="rounded-md bg-muted px-3 py-2 text-xs font-medium">
              {statusMessage}
            </p>
          )}
        </div>
      </div>

      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {STATUS_FILTERS.map((status) => (
              <button
                key={status}
                type="button"
                disabled={writing}
                onClick={() => setStatusFilter(status)}
                className={`rounded-full border px-2.5 py-0.5 text-xs font-medium ${
                  statusFilter === status
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border text-muted-foreground hover:bg-muted"
                }`}
              >
                {status}
              </button>
            ))}
          </div>
          <input
            type="search"
            disabled={writing}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter by ID, status, or payload..."
            className="w-64 rounded-md border bg-background px-3 py-1 text-xs"
          />
        </div>

        <div className="space-y-3">
          {filteredRecords.length === 0 ? (
            <div className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
              {loading ? "Loading records…" : available ? "No matching records. Change the filters or submit a new record." : "Record editing is unavailable."}
            </div>
          ) : (
            filteredRecords.map((row) => {
              const isExpanded = expandedId === row.id;
              return (
                <div key={row.id} className="rounded-lg border bg-card p-4 shadow-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs font-semibold">{row.id}</span>
                        <span className="rounded bg-muted px-2 py-0.5 text-[11px] font-medium">
                          {row.status}
                        </span>
                        <span className="text-xs text-muted-foreground">v{row.version}</span>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        Updated {row.updated_at}
                        {row.audit_checksum ? ` · SHA-256 ${row.audit_checksum.slice(0, 12)}…` : ""}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => setExpandedId(isExpanded ? null : row.id)}
                        className="rounded border px-2.5 py-1 text-xs font-medium hover:bg-muted"
                      >
                        {isExpanded ? "Hide JSON" : "Inspect"}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleUpdate(row)}
                        disabled={loading || writing || !available}
                        className="rounded border px-2.5 py-1 text-xs font-medium hover:bg-muted disabled:opacity-50"
                      >
                        Patch (v{row.version})
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(row)}
                        disabled={loading || writing || !available}
                        className="rounded border border-destructive/40 px-2.5 py-1 text-xs font-medium text-destructive hover:bg-destructive/10 disabled:opacity-50"
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                  {isExpanded && (
                    <pre className="mt-3 max-h-80 overflow-auto rounded bg-muted p-3 font-mono text-xs">
                      {JSON.stringify(row.payload_json, null, 2)}
                    </pre>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
      </>}
    </div>
  );
}
