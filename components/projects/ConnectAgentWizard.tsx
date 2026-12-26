"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import type { ProjectLanguage } from "@/lib/projects/projectTypes";
import type { CaptureReadinessReport } from "@/lib/projects/captureReadiness";
import {
  CONNECT_METHODS,
  FRAMEWORK_COMPATIBILITY,
  availabilityLabel,
  methodSelectableForOnboarding,
} from "@/lib/studio/connectMethods";
import { capabilitiesFromReadiness } from "@/lib/studio/capabilityProfile";
import {
  diagnosticFor,
  lifecycleFromEvidence,
  lifecycleLabel,
} from "@/lib/studio/connectionLifecycle";
import {
  isActiveCapturePolling,
  listProjectRuns,
  runFirstRunPollLoop,
} from "@/lib/studio/firstRunPolling";
import { DEMO_INGEST_KEY_PLACEHOLDER, buildSetupSnippet } from "@/lib/studio/setupSnippets";
import { EvidenceBadge } from "@/components/os/EvidenceBadge";

interface ConnectAgentWizardProps {
  isOpen: boolean;
  onClose: () => void;
  onProjectCreated?: (projectId: string) => void;
  demoMode?: boolean;
  presentation?: "modal" | "page";
  initialLanguage?: ProjectLanguage;
}

const STEP_LABELS = [
  "Identify the agent",
  "Configure the connection",
  "Instrument the agent",
  "Capture the first execution",
  "Validate and inspect",
] as const;

export function ConnectAgentWizard({
  isOpen,
  onClose,
  onProjectCreated,
  demoMode = false,
  presentation = "modal",
  initialLanguage = "typescript",
}: ConnectAgentWizardProps) {
  const [step, setStep] = useState<1 | 2 | 3 | 4 | 5>(1);
  const [projectName, setProjectName] = useState("");
  const [projectId, setProjectId] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [language, setLanguage] = useState<ProjectLanguage>(initialLanguage);
  const [methodId, setMethodId] = useState<string>(initialLanguage === "other" ? "rest" : initialLanguage);
  const [framework, setFramework] = useState<string>("custom");
  const [rawKey, setRawKey] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);
  const [copiedSnippet, setCopiedSnippet] = useState(false);
  const [waitingForRun, setWaitingForRun] = useState(false);
  const [timedOut, setTimedOut] = useState(false);
  const [capturedRunId, setCapturedRunId] = useState<string | null>(null);
  const [readiness, setReadiness] = useState<CaptureReadinessReport | null>(null);
  const [pollGeneration, setPollGeneration] = useState(0);
  const rawKeyRef = useRef<string | null>(null);
  rawKeyRef.current = rawKey;

  useEffect(() => {
    if (step === 1 && projectName) {
      const slug = projectName
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9_-]+/g, "-")
        .replace(/^-+|-+$/g, "");
      setProjectId(slug);
    }
  }, [projectName, step]);

  const captureProjectRef = useRef("");

  useEffect(() => {
    if (!projectId) return;
    if (captureProjectRef.current && captureProjectRef.current !== projectId) {
      setCapturedRunId(null);
      setReadiness(null);
      setTimedOut(false);
      setWaitingForRun(false);
    }
    captureProjectRef.current = projectId;
  }, [projectId]);

  useEffect(() => {
    if (!isActiveCapturePolling({ isOpen, step, projectId, demoMode })) return;

    const abort = new AbortController();
    const sessionProjectId = projectId;
    const notBeforeMs = Date.now();
    setWaitingForRun(true);
    setTimedOut(false);
    setCapturedRunId(null);
    setReadiness(null);

    void (async () => {
      const outcome = await runFirstRunPollLoop({
        projectId: sessionProjectId,
        notBeforeMs,
        signal: abort.signal,
        listRuns: ({ projectId: id, signal }) => listProjectRuns({ projectId: id, signal }),
      });
      if (abort.signal.aborted) return;
      if (outcome.kind === "timeout") {
        setTimedOut(true);
        setWaitingForRun(false);
        return;
      }
      if (outcome.kind !== "captured") return;
      setCapturedRunId(outcome.runId);
      setWaitingForRun(false);
      try {
        const ready = await fetch(`/api/projects/${encodeURIComponent(sessionProjectId)}/readiness`, {
          signal: abort.signal,
        });
        if (!ready.ok || abort.signal.aborted) return;
        const body = (await ready.json()) as { readiness: CaptureReadinessReport };
        if (!abort.signal.aborted && body.readiness?.projectId && body.readiness.projectId !== sessionProjectId) {
          return;
        }
        if (!abort.signal.aborted) setReadiness(body.readiness);
      } catch {
        // Readiness is supplementary; a persisted run already completed capture.
      }
    })();

    return () => {
      abort.abort();
    };
  }, [step, projectId, isOpen, demoMode, pollGeneration]);

  function resetTransientSecrets() {
    setRawKey(null);
    rawKeyRef.current = null;
  }

  function handleClose() {
    resetTransientSecrets();
    setStep(1);
    setError(null);
    setWaitingForRun(false);
    setCapturedRunId(null);
    setReadiness(null);
    setTimedOut(false);
    captureProjectRef.current = "";
    onClose();
  }

  const handleCloseRef = useRef(handleClose);
  handleCloseRef.current = handleClose;

  useEffect(() => {
    if (!isOpen || presentation !== "modal") return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") handleCloseRef.current();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, presentation]);

  if (!isOpen) return null;

  async function handleCreateProject() {
    if (demoMode) {
      setRawKey(DEMO_INGEST_KEY_PLACEHOLDER);
      setProjectId(projectId.trim() || "demo-walkthrough-agent");
      setStep(2);
      return;
    }
    if (!projectName.trim()) {
      setError("Project name is required.");
      return;
    }
    setError(null);
    try {
      const res = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: projectName.trim(),
          id: projectId.trim() || undefined,
          description: description.trim() || undefined,
          language,
          framework,
        }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        setError(data.error || "Failed to create project.");
        return;
      }
      const data = (await res.json()) as { project: { id: string }; rawIngestKey: string };
      setProjectId(data.project.id);
      setRawKey(data.rawIngestKey);
      setStep(2);
    } catch {
      setError("Network error while creating project.");
    }
  }

  const endpoint = typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:3000";
  const snippet = buildSetupSnippet({
    language,
    projectId,
    projectName,
    endpoint,
    ingestKey: rawKey || "ree_live_your_ingest_key_here",
    demoMode,
    methodId,
  });
  const capabilities = capabilitiesFromReadiness(readiness);
  const lifecycle = lifecycleFromEvidence({
    configured: Boolean(rawKey) || demoMode,
    demoMode,
    runId: capturedRunId,
    hasLimitations: capabilities.some((item) => item.id === "replay" && item.state !== "available"),
    failed: timedOut,
    waiting: waitingForRun,
  });
  const selectedMethod = CONNECT_METHODS.find((method) => method.id === methodId)
    ?? CONNECT_METHODS.find((method) => method.id === (language === "other" ? "rest" : language));

  const body = (
    <div className={presentation === "page" ? "os-panel" : "w-full max-w-2xl rounded-2xl border border-[var(--os-border)] bg-[var(--os-surface)] p-6 shadow-2xl"} data-testid="connect-agent-wizard">
      <div className="flex items-center justify-between border-b border-[var(--os-border)] pb-4">
        <div>
          <h2 className="text-lg font-bold">Connect an agent</h2>
          <p className="text-xs os-muted">
            Step {step} of 5: {STEP_LABELS[step - 1]}
          </p>
        </div>
        {presentation === "modal" ? (
          <button type="button" onClick={handleClose} className="os-ghost-btn" aria-label="Close connect wizard">
            ✕
          </button>
        ) : null}
      </div>

      {demoMode ? (
        <p className="mt-3 text-xs os-muted" data-testid="connect-demo-banner">
          Demonstration mode. No project is created, no ingest key is issued, and this walkthrough is not a live connection.
        </p>
      ) : null}

      {step === 1 && (
        <div className="space-y-4 py-4">
          <label className="block text-xs font-semibold">
            Agent or project name *
            <input
              type="text"
              value={projectName}
              onChange={(e) => setProjectName(e.target.value)}
              placeholder="e.g. Customer Support Agent"
              className="mt-1 w-full rounded-lg border border-[var(--os-border)] bg-transparent px-3 py-2 text-sm"
            />
          </label>
          <label className="block text-xs font-semibold">
            Project ID
            <input
              type="text"
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[var(--os-border)] bg-transparent px-3 py-2 font-mono text-xs"
            />
          </label>
          <label className="block text-xs font-semibold">
            Description (optional)
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={2}
              className="mt-1 w-full rounded-lg border border-[var(--os-border)] bg-transparent px-3 py-2 text-sm"
            />
          </label>
          <fieldset>
            <legend className="text-xs font-semibold mb-2">Language and integration method</legend>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {(
                [
                  { id: "typescript", label: "TypeScript / Node", desc: "SDK from npm" },
                  { id: "python", label: "Python", desc: "SDK from PyPI" },
                  { id: "other", label: "REST / any language", desc: "HTTP ingest" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setLanguage(opt.id);
                    setMethodId(opt.id === "other" ? "rest" : opt.id);
                  }}
                  className={`rounded-xl border p-3 text-left ${language === opt.id ? "border-[var(--os-accent)]" : "border-[var(--os-border)]"}`}
                >
                  <div className="text-xs font-bold">{opt.label}</div>
                  <div className="text-[11px] os-muted mt-0.5">{opt.desc}</div>
                </button>
              ))}
            </div>
          </fieldset>
          <fieldset>
            <legend className="text-xs font-semibold mb-2">Connection method</legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {CONNECT_METHODS.filter((method) => methodSelectableForOnboarding(method)).map((method) => (
                <button
                  key={method.id}
                  type="button"
                  onClick={() => {
                    setMethodId(method.id);
                    const [first] = method.supportedLanguages;
                    setLanguage(first === "python" || first === "typescript" ? first : "other");
                  }}
                  className={`rounded-xl border p-3 text-left ${methodId === method.id ? "border-[var(--os-accent)]" : "border-[var(--os-border)]"}`}
                >
                  <div className="text-xs font-bold">{method.displayName}</div>
                  <div className="text-[11px] os-muted mt-0.5">{availabilityLabel(method.availability)}</div>
                </button>
              ))}
            </div>
          </fieldset>
          <label className="block text-xs font-semibold">
            Framework if known (does not block custom agents)
            <select
              value={framework}
              onChange={(e) => setFramework(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[var(--os-border)] bg-transparent px-3 py-2 text-xs"
            >
              <option value="custom">Custom agent</option>
              {FRAMEWORK_COMPATIBILITY.filter((row) => row.id !== "custom-python" && row.id !== "custom-typescript" && row.id !== "http-any").map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name} — {availabilityLabel(row.availability)}
                </option>
              ))}
            </select>
          </label>
          {error ? <div className="rounded-lg bg-red-50 p-2.5 text-xs text-red-700">{error}</div> : null}
          <div className="flex justify-end pt-2">
            <button
              type="button"
              className="os-connect-btn"
              onClick={() => {
                if (!projectName.trim() && !demoMode) {
                  setError("Project name is required.");
                  return;
                }
                if (demoMode && !projectName.trim()) setProjectName("Demo walkthrough agent");
                setError(null);
                void handleCreateProject();
              }}
            >
              {demoMode ? "Continue with sample configuration" : "Create project and continue"}
            </button>
          </div>
        </div>
      )}

      {step === 2 && (
        <div className="space-y-4 py-4">
          {demoMode ? (
            <p className="text-xs">{diagnosticFor("demo_readonly").recovery}</p>
          ) : (
            <div className="rounded-xl border border-amber-200 bg-amber-50/80 p-3.5 text-xs">
              This ingest key is scoped to project <span className="os-mono">{projectId}</span> for ingestion only.
              It cannot open Studio, read other projects, replay, or execute tools. It is shown once.
            </div>
          )}
          <p className="text-xs">
            Ingestion endpoint: <span className="os-mono">{endpoint}</span>
          </p>
          <p className="text-xs">
            Install: <span className="os-mono">{selectedMethod?.install}</span>
          </p>
          <p className="text-xs os-muted" data-testid="connect-method-scope">{selectedMethod?.summary}</p>
          <label className="block text-xs font-semibold">
            Project ingest key
            <div className="mt-1 flex items-center gap-2">
              <input
                type="text"
                readOnly
                data-testid="project-ingest-key"
                value={demoMode ? DEMO_INGEST_KEY_PLACEHOLDER : rawKey || ""}
                className="w-full rounded-lg border border-[var(--os-border)] bg-transparent px-3 py-2 font-mono text-xs"
              />
              {!demoMode ? (
                <button
                  type="button"
                  className="os-ghost-btn shrink-0"
                  onClick={() => {
                    if (rawKey) {
                      void navigator.clipboard.writeText(rawKey);
                      setCopiedKey(true);
                      setTimeout(() => setCopiedKey(false), 2000);
                    }
                  }}
                >
                  {copiedKey ? "Copied" : "Copy key"}
                </button>
              ) : null}
            </div>
          </label>
          <p className="text-[11px] os-muted">
            Environment: {selectedMethod?.env?.join(", ")}
          </p>
          <div className="flex justify-between pt-2">
            <button type="button" className="os-ghost-btn" onClick={() => setStep(1)}>
              Back
            </button>
            <button type="button" className="os-connect-btn" onClick={() => setStep(3)}>
              Instrumentation
            </button>
          </div>
        </div>
      )}

      {step === 3 && (
        <div className="space-y-4 py-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold">Minimal working example</span>
            <button
              type="button"
              className="os-ghost-btn"
              onClick={() => {
                void navigator.clipboard.writeText(snippet);
                setCopiedSnippet(true);
                setTimeout(() => setCopiedSnippet(false), 2000);
              }}
            >
              {copiedSnippet ? "Copied" : "Copy snippet"}
            </button>
          </div>
          <pre className="max-h-64 overflow-x-auto rounded-xl bg-[var(--os-chrome)] p-3.5 text-xs font-mono leading-relaxed">{snippet}</pre>
          <p className="text-xs os-muted">
            Runnable examples: <span className="os-mono">{selectedMethod?.exampleReference}</span>
          </p>
          {framework !== "custom" ? (
            <p className="text-xs">
              {FRAMEWORK_COMPATIBILITY.find((row) => row.id === framework)?.notes ??
                "No native framework adapter. Use the generic SDK or REST path."}
            </p>
          ) : null}
          <div className="flex justify-between pt-2">
            <button type="button" className="os-ghost-btn" onClick={() => setStep(2)}>
              Back
            </button>
            <button type="button" className="os-connect-btn" onClick={() => setStep(4)}>
              Capture first execution
            </button>
          </div>
        </div>
      )}

      {step === 4 && (
        <div className="space-y-4 py-4 text-center">
          <p className="text-sm font-bold">{lifecycleLabel(lifecycle)}</p>
          {demoMode ? (
            <p className="text-xs os-muted">
              In a private Studio this step polls until a run is persisted for the project. Public demo never completes a live connection.
            </p>
          ) : waitingForRun && !timedOut ? (
            <p className="text-xs os-muted">Run the agent normally. Polling stops when a run arrives, when this wizard closes, or after 90 seconds.</p>
          ) : timedOut ? (
            <div className="text-xs">
              <p>{diagnosticFor("network_timeout").title}</p>
              <p className="os-muted">{diagnosticFor("network_timeout").recovery}</p>
              <button type="button" className="os-connect-btn mt-3" data-testid="first-run-retry" onClick={() => setPollGeneration((n) => n + 1)}>
                Retry
              </button>
            </div>
          ) : capturedRunId ? (
            <p className="text-xs" data-testid="first-run-id">First execution persisted: {capturedRunId}</p>
          ) : (
            <p className="text-xs os-muted">Start your agent, then continue. Onboarding is not complete until a run is stored for this project.</p>
          )}
          <div className="flex justify-between pt-2">
            <button type="button" className="os-ghost-btn" onClick={() => setStep(3)}>
              Back
            </button>
            <button
              type="button"
              className="os-connect-btn"
              disabled={!demoMode && !capturedRunId}
              onClick={() => setStep(5)}
            >
              Validate
            </button>
          </div>
        </div>
      )}

      {step === 5 && (
        <div className="space-y-4 py-4">
          {demoMode ? (
            <p className="text-xs">{diagnosticFor("demo_readonly").title}. Sample evidence lives on Executions; this is not your agent.</p>
          ) : capturedRunId ? (
            <>
              <p className="text-sm font-bold" data-testid="first-run-captured">First run captured</p>
              <p className="text-xs os-muted">
                Evidence is associated with project <span className="os-mono">{projectId}</span>
                {" "}(<span className="os-mono" data-testid="validated-run-id">{capturedRunId}</span>). Observation is not replayability.
              </p>
              <ul className="text-xs space-y-1">
                {capabilities.slice(0, 8).map((cap) => (
                  <li key={cap.id} className="flex items-center justify-between gap-2">
                    <span>{cap.label}</span>
                    <EvidenceBadge state={cap.state} />
                  </li>
                ))}
              </ul>
              <div className="flex flex-wrap gap-2 pt-2">
                <Link href={`/dashboard/runs/${capturedRunId}`} className="os-connect-btn" onClick={resetTransientSecrets}>
                  Open execution
                </Link>
                <Link href={`/dashboard/runs?projectId=${encodeURIComponent(projectId)}`} className="os-ghost-btn" onClick={resetTransientSecrets}>
                  Execution history
                </Link>
                <Link href="/dashboard/agents" className="os-ghost-btn" onClick={() => { resetTransientSecrets(); onProjectCreated?.(projectId); handleClose(); }}>
                  Agents workspace
                </Link>
              </div>
            </>
          ) : (
            <p className="text-xs">No persisted execution yet. Go back and run the agent.</p>
          )}
        </div>
      )}
    </div>
  );

  if (presentation === "page") return body;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-sm p-4 overflow-y-auto"
      role="presentation"
      onKeyDown={(event) => {
        if (event.key === "Escape") handleClose();
      }}
    >
      {body}
    </div>
  );
}

export function IntegrationMethodList() {
  return (
    <ul data-testid="integration-method-list">
      {CONNECT_METHODS.map((method) => (
        <li key={method.id} data-method={method.id} data-testid={`integration-method-${method.id}`} style={{ marginBottom: 8 }}>
          <span className="text-sm">{method.displayName}</span>{" "}
          <EvidenceBadge state={method.support}>{availabilityLabel(method.availability)}</EvidenceBadge>
          {!methodSelectableForOnboarding(method) ? (
            <span className="text-[11px] os-muted"> — not a live onboarding path</span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
