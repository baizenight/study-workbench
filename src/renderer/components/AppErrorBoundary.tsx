import { Component, type ReactNode } from 'react';

interface AppErrorBoundaryProps {
  children: ReactNode;
}

interface AppErrorBoundaryState {
  hasError: boolean;
}

/**
 * 整窗渲染异常兜底：未捕获的渲染错误显示可读错误页与重新载入入口，
 * 避免 React 卸载整棵树后只剩空白窗口。数据已由主进程持久化，重新载入不会丢数据。
 */
export class AppErrorBoundary extends Component<AppErrorBoundaryProps, AppErrorBoundaryState> {
  override state: AppErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): AppErrorBoundaryState {
    return { hasError: true };
  }

  override render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div className="app-fatal" role="alert">
          <h1 className="app-fatal-title">页面遇到意外错误</h1>
          <p className="app-fatal-message">
            应用渲染时出现异常。你的本地数据不受影响，可以重新载入工作台继续使用。
          </p>
          <button
            type="button"
            className="button button-primary"
            onClick={() => window.location.reload()}
          >
            重新载入
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
