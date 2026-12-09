"use client";

import { useEffect, useState } from "react";

export function OsStatusBar({
  operatingMode,
  readOnlyDemo,
}: {
  operatingMode: string;
  readOnlyDemo: boolean;
}) {
  const [version, setVersion] = useState<string>("");
  const [reachable, setReachable] = useState<boolean | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const res = await fetch("/api/health");
        if (!res.ok) {
          if (!cancelled) setReachable(false);
          return;
        }
        const data = (await res.json()) as { version?: string; ok?: boolean };
        if (!cancelled) {
          setReachable(data.ok !== false);
          setVersion(data.version ?? "");
        }
      } catch {
        if (!cancelled) setReachable(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  const modeLabel =
    operatingMode === "hosted_demo"
      ? "Public demo"
      : operatingMode === "self_hosted"
        ? "Private self-hosted"
        : operatingMode === "personal_local"
          ? "Local"
          : operatingMode;

  return (
    <footer className="os-statusbar">
      <span>{modeLabel}</span>
      <span className="os-sep">·</span>
      <span>{reachable === null ? "Checking service…" : reachable ? "Studio reachable" : "Studio unreachable"}</span>
      {version ? (
        <>
          <span className="os-sep">·</span>
          <span className="os-mono">{version}</span>
        </>
      ) : null}
      {readOnlyDemo ? (
        <>
          <span className="os-sep">·</span>
          <span>Read only</span>
        </>
      ) : null}
    </footer>
  );
}
