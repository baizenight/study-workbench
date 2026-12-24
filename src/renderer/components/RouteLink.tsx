import type { ReactNode } from 'react';
import { navigate } from '../router';

interface RouteLinkProps {
  to: string;
  className?: string;
  children: ReactNode;
}

/** 应用内页面链接：保留 href 语义/中键打开，左键在当前窗口内直接走 hash 路由。 */
export function RouteLink({ to, className, children }: RouteLinkProps): React.JSX.Element {
  return (
    <a
      className={className}
      href={`#${to}`}
      onClick={(event) => {
        event.preventDefault();
        navigate(to);
      }}
    >
      {children}
    </a>
  );
}
