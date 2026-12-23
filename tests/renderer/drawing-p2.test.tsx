// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('mermaid', () => ({
  default: {
    initialize: vi.fn(),
    render: vi.fn(async () => ({
      svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"></svg>'
    }))
  }
}));

import { DrawingBlock } from '../../src/renderer/drawing/DrawingBlock';
import { FunctionGraphView } from '../../src/renderer/drawing/FunctionGraphView';
import { GeometryFigureView } from '../../src/renderer/drawing/GeometryFigureView';

afterEach(() => {
  cleanup();
});

describe('绘图渲染边界与错误提示', () => {
  it('几何图 bounds 极大时显示配置错误且不输出 NaN/Infinity', () => {
    const source = JSON.stringify({
      points: [
        { id: 'A', x: 0, y: 0 },
        { id: 'B', x: 1, y: 0 }
      ],
      bounds: { xMin: -1e308, xMax: 1e308, yMin: -1, yMax: 1 }
    });
    const { container } = render(<GeometryFigureView source={source} />);
    expect(screen.getByText('几何图配置无效')).toBeInTheDocument();
    expect(container.querySelector('svg')).toBeNull();
    expect(container.textContent).not.toContain('NaN');
    expect(container.textContent).not.toContain('Infinity');
  });

  it('函数图源码超过 8000 字符时显示错误提示', () => {
    render(<FunctionGraphView source={' '.repeat(8001)} />);
    expect(screen.getByText('函数图配置无效')).toBeInTheDocument();
    expect(screen.getByText('函数图源码不能超过 8000 个字符')).toBeInTheDocument();
  });

  it('保存失败时剥离 Electron IPC 包装前缀', async () => {
    const validFunction = JSON.stringify({ expressions: ['x'], xMin: -1, xMax: 1 });
    render(
      <DrawingBlock
        kind="function"
        source={validFunction}
        canSave
        onSave={() =>
          Promise.reject(
            new Error(
              "Error invoking remote method 'workbench:save-artifact': Error: 磁盘已满"
            )
          )
        }
      />
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '保存为产物' }));
    });
    expect(await screen.findByText('保存失败：磁盘已满')).toBeInTheDocument();
    expect(screen.queryByText(/Error invoking remote method/)).not.toBeInTheDocument();
  });
});
