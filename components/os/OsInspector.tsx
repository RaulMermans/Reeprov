"use client";

import { useWorkspace } from "@/components/os/WorkspaceProvider";

export function OsInspector() {
  const { inspectorOpen, inspectorWidth, setInspectorWidth, selection, setSelection } = useWorkspace();
  if (!inspectorOpen || !selection) return null;

  return (
    <aside className="os-inspector" style={{ width: inspectorWidth }} aria-label="Evidence inspector">
      <div
        className="os-inspector-resize"
        role="separator"
        aria-orientation="vertical"
        onMouseDown={(event) => {
          event.preventDefault();
          const startX = event.clientX;
          const startW = inspectorWidth;
          function move(ev: MouseEvent) {
            setInspectorWidth(startW + (startX - ev.clientX));
          }
          function up() {
            window.removeEventListener("mousemove", move);
            window.removeEventListener("mouseup", up);
          }
          window.addEventListener("mousemove", move);
          window.addEventListener("mouseup", up);
        }}
      />
      <div className="os-inspector-head">
        <div>
          <p className="os-kicker">Inspector</p>
          <h2 className="os-h2">{selection.title}</h2>
          {selection.subtitle ? <p className="os-muted">{selection.subtitle}</p> : null}
        </div>
        <button type="button" className="os-icon-btn" onClick={() => setSelection(null)} aria-label="Close inspector">
          ×
        </button>
      </div>
      <dl className="os-inspector-fields">
        {selection.fields.map((field) => (
          <div key={field.label} className="os-meta">
            <dt>{field.label}</dt>
            <dd className={field.mono ? "os-mono" : undefined}>{field.value}</dd>
          </div>
        ))}
      </dl>
      {selection.warnings?.length ? (
        <div className="os-inspector-warnings">
          {selection.warnings.map((warning) => (
            <p key={warning}>{warning}</p>
          ))}
        </div>
      ) : null}
    </aside>
  );
}
