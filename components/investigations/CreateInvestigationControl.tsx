"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { mergeAuthHeaders } from "@/lib/auth/internalKey";
import { useDashboardAuth } from "@/lib/auth/dashboardAuthContext";
import type { Investigation } from "@/lib/core/contracts/investigation";

export function CreateInvestigationControl({
  projectId,
  runId,
  runStatus,
}: {
  projectId: string;
  runId: string;
  runStatus?: string;
}) {
  const { readOnlyDemo, onUnauthorized } = useDashboardAuth();
  const router = useRouter();
  const [existing, setExisting] = useState<Investigation[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/investigations?baselineRunId=${encodeURIComponent(runId)}`, { headers: mergeAuthHeaders() })
      .then((res) => (res.ok ? res.json() : { investigations: [] }))
      .then((data: { investigations?: Investigation[] }) => {
        if (!cancelled) setExisting(data.investigations ?? []);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [runId]);

  if (readOnlyDemo) {
    const demo = existing[0];
    return demo ? (
      <Link className="os-link" href={`/dashboard/investigations/${demo.id}`}>Open investigation</Link>
    ) : null;
  }

  async function create(force = false) {
    setBusy(true);
    setError(null);
    try {
      if (!force && existing.length > 0) return;
      const res = await fetch("/api/investigations", {
        method: "POST",
        headers: { ...mergeAuthHeaders(), "content-type": "application/json" },
        body: JSON.stringify({ projectId, baselineRunId: runId }),
      });
      if (res.status === 401) {
        onUnauthorized("Access key expired or invalid. Please unlock again.");
        return;
      }
      if (!res.ok) {
        const body = await res.json().catch(() => ({})) as { error?: string };
        setError(body.error ?? "Could not create investigation.");
        return;
      }
      const data = await res.json() as { investigation: Investigation };
      router.push(`/dashboard/investigations/${data.investigation.id}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <p className="os-muted" style={{ fontSize: 12, marginBottom: 8 }}>
        Process status {runStatus ?? "unknown"} does not prove a correct outcome.
      </p>
      {existing.length > 0 ? (
        <div>
          <p className="os-muted" style={{ fontSize: 12 }}>Existing cases for this execution:</p>
          <ul>
            {existing.map((inv) => (
              <li key={inv.id}>
                <Link className="os-link" href={`/dashboard/investigations/${inv.id}`}>{inv.title}</Link>
                <span className="os-muted"> · {inv.status}</span>
              </li>
            ))}
          </ul>
          <button className="os-connect-btn" type="button" disabled={busy} onClick={() => void create(true)}>
            Create separate case
          </button>
        </div>
      ) : (
        <button className="os-connect-btn" type="button" disabled={busy} onClick={() => void create(true)}>
          {busy ? "Creating…" : "Investigate"}
        </button>
      )}
      {error ? <p className="os-muted">{error}</p> : null}
    </div>
  );
}
