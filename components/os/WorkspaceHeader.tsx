export function WorkspaceHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: React.ReactNode;
}) {
  return (
    <header className="os-workspace-header">
      <div>
        <h1 className="os-h1">{title}</h1>
        {description ? <p className="os-lede">{description}</p> : null}
      </div>
      {actions ? <div className="os-workspace-actions">{actions}</div> : null}
    </header>
  );
}

export function MetaField({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="os-meta">
      <dt>{label}</dt>
      <dd className={mono ? "os-mono" : undefined}>{value}</dd>
    </div>
  );
}
