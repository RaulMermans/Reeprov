export function EmptyState({
  title,
  body,
  action,
}: {
  title: string;
  body: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="os-empty" role="status">
      <p className="os-empty-title">{title}</p>
      <p className="os-empty-body">{body}</p>
      {action}
    </div>
  );
}

export function ErrorState({ title, body }: { title: string; body: string }) {
  return (
    <div className="os-error" role="alert">
      <p className="os-empty-title">{title}</p>
      <p className="os-empty-body">{body}</p>
    </div>
  );
}
