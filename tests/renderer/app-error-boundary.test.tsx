// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppErrorBoundary } from '../../src/renderer/components/AppErrorBoundary';
import { ComingSoonPanel } from '../../src/renderer/components/ComingSoonPanel';

function ThrowingChild(): React.JSX.Element {
  throw new Error('render boom');
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('整窗渲染错误兜底', () => {
  it('子组件渲染抛错时显示可读错误页与重新载入入口，不让整棵树静默卸载', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <AppErrorBoundary>
        <ThrowingChild />
      </AppErrorBoundary>
    );

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('页面遇到意外错误');
    expect(alert).toHaveTextContent('你的本地数据不受影响');
    expect(screen.getByRole('button', { name: '重新载入' })).toBeInTheDocument();
    consoleError.mockRestore();
  });

  it('通用引导面板未显式提供 badge 时不再默认显示“占位页面”', () => {
    render(<ComingSoonPanel title="请先选择或创建工作区" description="在左侧新建工作区" />);

    expect(screen.getByText('请先选择或创建工作区')).toBeInTheDocument();
    expect(screen.queryByText('占位页面')).not.toBeInTheDocument();
  });
});
