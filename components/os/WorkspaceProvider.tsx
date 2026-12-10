"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { applyThemeClass, persistTheme, readStoredTheme, type OsTheme } from "@/lib/studio/theme";
import {
  clampInspectorWidth,
  INSPECTOR_WIDTH_KEY,
  parseInspectorWidth,
  SIDEBAR_COLLAPSED_KEY,
  type InspectorSelection,
} from "@/lib/studio/workspaceState";

interface WorkspaceContextValue {
  theme: OsTheme;
  setTheme: (theme: OsTheme) => void;
  sidebarCollapsed: boolean;
  setSidebarCollapsed: (value: boolean) => void;
  inspectorOpen: boolean;
  inspectorWidth: number;
  setInspectorWidth: (width: number) => void;
  selection: InspectorSelection | null;
  setSelection: (selection: InspectorSelection | null) => void;
  paletteOpen: boolean;
  setPaletteOpen: (open: boolean) => void;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

export function WorkspaceProvider({ children }: { children: React.ReactNode }) {
  const [theme, setThemeState] = useState<OsTheme>("dark");
  const [sidebarCollapsed, setSidebarCollapsedState] = useState(false);
  const [inspectorWidth, setInspectorWidthState] = useState(320);
  const [selection, setSelection] = useState<InspectorSelection | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);

  useEffect(() => {
    const stored = readStoredTheme();
    setThemeState(stored);
    applyThemeClass(stored);
    try {
      setInspectorWidthState(parseInspectorWidth(localStorage.getItem(INSPECTOR_WIDTH_KEY)));
      setSidebarCollapsedState(localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "1");
    } catch {
      // ignore
    }
    const mq = window.matchMedia("(max-width: 767px)");
    const collapseWhenNarrow = () => {
      if (mq.matches) setSidebarCollapsedState(true);
    };
    collapseWhenNarrow();
    mq.addEventListener("change", collapseWhenNarrow);
    return () => mq.removeEventListener("change", collapseWhenNarrow);
  }, []);

  const setTheme = useCallback((next: OsTheme) => {
    setThemeState(next);
    persistTheme(next);
  }, []);

  const setSidebarCollapsed = useCallback((value: boolean) => {
    setSidebarCollapsedState(value);
    try {
      localStorage.setItem(SIDEBAR_COLLAPSED_KEY, value ? "1" : "0");
    } catch {
      // ignore
    }
  }, []);

  const setInspectorWidth = useCallback((width: number) => {
    const next = clampInspectorWidth(width);
    setInspectorWidthState(next);
    try {
      localStorage.setItem(INSPECTOR_WIDTH_KEY, String(next));
    } catch {
      // ignore
    }
  }, []);

  const value = useMemo(
    () => ({
      theme,
      setTheme,
      sidebarCollapsed,
      setSidebarCollapsed,
      inspectorOpen: selection !== null,
      inspectorWidth,
      setInspectorWidth,
      selection,
      setSelection,
      paletteOpen,
      setPaletteOpen,
    }),
    [theme, setTheme, sidebarCollapsed, setSidebarCollapsed, inspectorWidth, setInspectorWidth, selection, paletteOpen],
  );

  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace() {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) throw new Error("useWorkspace requires WorkspaceProvider");
  return ctx;
}
