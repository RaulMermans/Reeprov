"use client";

import Link from "next/link";
import { ConnectAgentWizard, IntegrationMethodList } from "@/components/projects/ConnectAgentWizard";
import { WorkspaceHeader } from "@/components/os/WorkspaceHeader";
import { EvidenceBadge } from "@/components/os/EvidenceBadge";
import { useDashboardAuth } from "@/lib/auth/dashboardAuthContext";
import { FRAMEWORK_COMPATIBILITY, availabilityLabel } from "@/lib/studio/connectMethods";

export default function ConnectAgentPage() {
  const { readOnlyDemo } = useDashboardAuth();

  return (
    <div>
      <WorkspaceHeader
        title="Connect Agent"
        description="Any agent. One debugging workspace. Register the agent, instrument a boundary, run it normally, then open the persisted execution. Framework adapters and OTLP are not required for a first connection."
      />

      {readOnlyDemo ? (
        <div className="os-panel" style={{ marginBottom: 12 }} data-testid="public-connect-notice">
          Public demo is educational only. Visitors cannot create projects, provision ingest keys, or ingest live agents on this shared instance.
          Install Reeprov locally to connect a real agent.
        </div>
      ) : null}

      <ConnectAgentWizard
        isOpen
        onClose={() => undefined}
        demoMode={Boolean(readOnlyDemo)}
        presentation="page"
      />

      <section className="os-panel" style={{ marginTop: 16 }}>
        <h2 className="os-h2">Integration methods</h2>
        <IntegrationMethodList />
      </section>

      <section className="os-panel" style={{ marginTop: 16 }}>
        <h2 className="os-h2">Framework compatibility</h2>
        <p className="os-muted text-xs" style={{ marginBottom: 8 }}>
          Native adapter means first-party instrumentation. Generic SDK or REST does not imply a verified framework adapter.
        </p>
        <ul>
          {FRAMEWORK_COMPATIBILITY.map((row) => (
            <li key={row.id} style={{ marginBottom: 6 }}>
              {row.name}{" "}
              <EvidenceBadge state={row.availability}>{availabilityLabel(row.availability)}</EvidenceBadge>
              <span className="os-muted text-xs"> — {row.notes}</span>
            </li>
          ))}
        </ul>
      </section>

      <p className="os-muted" style={{ marginTop: 16 }}>
        Examples: <span className="os-mono">examples/connect/python-agent</span>,{" "}
        <span className="os-mono">examples/connect/typescript-agent</span>,{" "}
        <span className="os-mono">examples/connect/http-agent</span>.{" "}
        <Link className="os-link" href="/dashboard/agents">
          Agents workspace
        </Link>
        .
      </p>
    </div>
  );
}
