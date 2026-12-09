export const INSPECTOR_WIDTH_KEY = "reeprov.os.inspectorWidth";
export const SIDEBAR_COLLAPSED_KEY = "reeprov.os.sidebarCollapsed";

export interface InspectorSelection {
  title: string;
  subtitle?: string;
  fields: Array<{ label: string; value: string; mono?: boolean }>;
  warnings?: string[];
}

export function clampInspectorWidth(width: number): number {
  return Math.min(480, Math.max(240, Math.round(width)));
}

export function parseInspectorWidth(raw: string | null): number {
  const n = raw ? Number(raw) : 320;
  if (!Number.isFinite(n)) return 320;
  return clampInspectorWidth(n);
}
