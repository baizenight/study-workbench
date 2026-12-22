import type { ReactNode } from 'react';

interface PageShellProps {
  title: string;
  meta?: ReactNode;
  children: ReactNode;
}

export function PageShell({ title, meta, children }: PageShellProps): React.JSX.Element {
  return (
    <section className="page" aria-labelledby="page-heading">
      <header className="page-header">
        <h1 id="page-heading" className="page-title">
          {title}
        </h1>
        {meta ? <div className="page-meta">{meta}</div> : null}
      </header>
      {children}
    </section>
  );
}
