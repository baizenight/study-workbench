import { Component, type ReactNode } from 'react';

export const MARKDOWN_RENDER_ERROR_MESSAGE = '渲染失败，请复制 Markdown 原文查看';

export interface MarkdownErrorBoundaryProps {
  children: ReactNode;
  fallbackMessage?: string;
}

interface MarkdownErrorBoundaryState {
  hasError: boolean;
}

export class MarkdownErrorBoundary extends Component<
  MarkdownErrorBoundaryProps,
  MarkdownErrorBoundaryState
> {
  override state: MarkdownErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): MarkdownErrorBoundaryState {
    return { hasError: true };
  }

  override render(): ReactNode {
    if (this.state.hasError) {
      return (
        <p className="library-digest-render-error" role="alert">
          {this.props.fallbackMessage ?? MARKDOWN_RENDER_ERROR_MESSAGE}
        </p>
      );
    }
    return this.props.children;
  }
}
