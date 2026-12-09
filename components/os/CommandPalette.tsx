"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { commandDestinations, isTypingTarget } from "@/lib/studio/navigation";
import { useWorkspace } from "@/components/os/WorkspaceProvider";

export function CommandPalette({ readOnlyDemo }: { readOnlyDemo: boolean }) {
  const { paletteOpen, setPaletteOpen, setTheme, theme } = useWorkspace();
  const router = useRouter();
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const destinations = useMemo(() => commandDestinations(readOnlyDemo), [readOnlyDemo]);

  const actions = useMemo(
    () => [
      {
        id: "theme",
        label: theme === "dark" ? "Switch to light theme" : "Switch to dark theme",
        keywords: "theme dark light appearance",
        run: () => setTheme(theme === "dark" ? "light" : "dark"),
      },
    ],
    [setTheme, theme],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const nav = destinations.filter((item) => !q || item.keywords.includes(q) || item.label.toLowerCase().includes(q));
    const extra = actions.filter((item) => !q || item.keywords.includes(q) || item.label.toLowerCase().includes(q));
    return { nav, extra };
  }, [actions, destinations, query]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        if (isTypingTarget(event.target) && event.key.toLowerCase() === "k" && !event.metaKey && !event.ctrlKey) return;
        event.preventDefault();
        setPaletteOpen(!paletteOpen);
      }
      if (event.key === "Escape" && paletteOpen) {
        setPaletteOpen(false);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [paletteOpen, setPaletteOpen]);

  useEffect(() => {
    if (paletteOpen) {
      setQuery("");
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [paletteOpen]);

  if (!paletteOpen) return null;

  return (
    <div className="os-palette-backdrop" role="presentation" onClick={() => setPaletteOpen(false)}>
      <div
        className="os-palette"
        role="dialog"
        aria-label="Command palette"
        onClick={(event) => event.stopPropagation()}
      >
        <input
          ref={inputRef}
          className="os-palette-input"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Go to a workspace…"
          aria-label="Filter commands"
        />
        <ul className="os-palette-list">
          {filtered.nav.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                className="os-palette-item"
                onClick={() => {
                  router.push(item.href);
                  setPaletteOpen(false);
                }}
              >
                <span>{item.label}</span>
                <span className="os-mono os-muted">{item.href}</span>
              </button>
            </li>
          ))}
          {filtered.extra.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                className="os-palette-item"
                onClick={() => {
                  item.run();
                  setPaletteOpen(false);
                }}
              >
                {item.label}
              </button>
            </li>
          ))}
          {filtered.nav.length === 0 && filtered.extra.length === 0 ? (
            <li className="os-muted" style={{ padding: "8px 12px" }}>
              No matching destinations
            </li>
          ) : null}
        </ul>
      </div>
    </div>
  );
}
