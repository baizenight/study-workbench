interface ComingSoonPanelProps {
  title: string;
  description: string;
  badge?: string;
}

export function ComingSoonPanel({
  title,
  description,
  badge = '占位页面'
}: ComingSoonPanelProps): React.JSX.Element {
  return (
    <div className="placeholder-panel">
      <span className="badge">{badge}</span>
      <h2 className="placeholder-title">{title}</h2>
      <p className="placeholder-description">{description}</p>
    </div>
  );
}
