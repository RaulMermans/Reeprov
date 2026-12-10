import type { CapabilityState } from "@/lib/studio/capabilityProfile";
import type { ConnectSupport } from "@/lib/studio/connectMethods";

const capabilityLabel: Record<CapabilityState, string> = {
  verified: "Verified",
  available: "Available",
  partial: "Partial",
  unsupported: "Unsupported",
  unverified: "Unverified",
  not_configured: "Not configured",
  missing_prerequisites: "Missing prerequisites",
};

export function EvidenceBadge({
  state,
  children,
}: {
  state: CapabilityState | ConnectSupport | string;
  children?: React.ReactNode;
}) {
  const label = children ?? (state in capabilityLabel ? capabilityLabel[state as CapabilityState] : state);
  return <span className={`os-badge os-badge-${state}`}>{label}</span>;
}

export function StatusDot({ tone, label }: { tone: "ok" | "warn" | "err" | "muted"; label: string }) {
  return (
    <span className="os-status">
      <span className={`os-status-dot os-status-${tone}`} aria-hidden />
      {label}
    </span>
  );
}
