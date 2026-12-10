"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { ConnectAgentWizard } from "@/components/projects/ConnectAgentWizard";
import { EvidenceBadge } from "@/components/os/EvidenceBadge";
import { WorkspaceHeader } from "@/components/os/WorkspaceHeader";
import { useDashboardAuth } from "@/lib/auth/dashboardAuthContext";
import { CONNECT_METHODS, supportLabel, type ConnectMethod } from "@/lib/studio/connectMethods";

export default function ConnectAgentPage() {
  const { readOnlyDemo } = useDashboardAuth();
  const [selectedId, setSelectedId] = useState("typescript");
  const [wizardOpen, setWizardOpen] = useState(false);
  const selected = useMemo(() => {
    return CONNECT_METHODS.find((method) => method.id === selectedId) ?? CONNECT_METHODS[0]!;
  }, [selectedId]);

  return (
    <div>
      <WorkspaceHeader
        title="Connect Agent"
        description="Any agent. One debugging workspace. Capture is available today through the SDKs and REST API. Universal framework adapters and OTLP ingest are not implemented in this sprint."
        actions={
          readOnlyDemo ? null : (
            <button type="button" className="os-connect-btn" onClick={() => setWizardOpen(true)}>
              Create project
            </button>
          )
        }
      />

      {readOnlyDemo ? (
        <div className="os-panel" style={{ marginBottom: 12 }}>
          Public demo is educational only. It does not issue ingest credentials or accept ingested runs from visitors.
        </div>
      ) : null}

      <div className="os-grid os-grid-2">
        <section className="os-panel">
          <h2 className="os-h2">Connection methods</h2>
          <ul>
            {CONNECT_METHODS.map((method) => (
              <li key={method.id} style={{ marginBottom: 8 }}>
                <button type="button" className="os-ghost-btn" onClick={() => setSelectedId(method.id)}>
                  {method.name}
                </button>{" "}
                <EvidenceBadge state={method.support}>{supportLabel(method.support)}</EvidenceBadge>
              </li>
            ))}
          </ul>
        </section>
        <MethodDetail method={selected} readOnlyDemo={Boolean(readOnlyDemo)} />
      </div>

      <p className="os-muted" style={{ marginTop: 16 }}>
        Working examples: <span className="os-mono">examples/external-agents/incident-triage</span>,{" "}
        <span className="os-mono">examples/dogfood/typescript-support-agent</span>,{" "}
        <span className="os-mono">examples/dogfood/python-support-agent</span>.
        {" "}Also see <Link className="os-link" href="/dashboard/agents">Agents</Link>.
      </p>

      {!readOnlyDemo ? (
        <ConnectAgentWizard isOpen={wizardOpen} onClose={() => setWizardOpen(false)} />
      ) : null}
    </div>
  );
}

function MethodDetail({ method, readOnlyDemo }: { method: ConnectMethod; readOnlyDemo: boolean }) {
  const example = method.example?.replaceAll("$REEPROV_INGEST_KEY", readOnlyDemo ? "<not issued in public demo>" : "$REEPROV_INGEST_KEY");

  return (
    <section className="os-panel">
      <h2 className="os-h2">{method.name}</h2>
      <p>{method.summary}</p>
      {method.install ? (
        <p>
          Install: <span className="os-mono">{method.install}</span>
        </p>
      ) : null}
      {method.env ? (
        <p>
          Environment: {method.env.map((name) => (
            <code key={name} className="os-mono" style={{ marginRight: 8 }}>
              {name}
            </code>
          ))}
        </p>
      ) : null}
      {example ? (
        <pre className="os-mono" style={{ whiteSpace: "pre-wrap", fontSize: 12 }}>
          {example}
        </pre>
      ) : (
        <p className="os-muted">No copyable setup in this sprint — this path is not implemented.</p>
      )}
      {method.publicLiveCredentials ? (
        <p>This method would provision credentials. It is not offered here.</p>
      ) : (
        <p className="os-muted">No live credentials are shown or generated on this page in public demo mode.</p>
      )}
    </section>
  );
}
