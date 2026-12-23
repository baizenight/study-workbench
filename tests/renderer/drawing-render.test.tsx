// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildFunctionGraphScene,
  geometryBounds,
  parseFunctionGraphJson,
  parseGeometryJson,
  serializeGeometrySpec,
  type DrawingKind
} from '../../src/shared/drawings';

const mermaidMock = vi.hoisted(() => ({
  initialize: vi.fn(),
  render: vi.fn<(id: string, text: string) => Promise<{ svg: string }>>()
}));

vi.mock('mermaid', () => ({ default: mermaidMock }));

import {
  DrawingBlock,
  DrawingView,
  FunctionGraphView,
  GeometryFigureView,
  MermaidDiagram,
  SvgDiagram
} from '../../src/renderer/drawing';

const fixtureDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/drawings');

function readFixture(name: string): string {
  return fs.readFileSync(path.join(fixtureDir, name), 'utf8');
}

const MERMAID_OK_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 60"><rect x="1" y="1" width="20" height="10" fill="currentColor"/><text x="4" y="20">mock</text></svg>';

const SVG_DATA_URL_PREFIX = 'data:image/svg+xml;charset=utf-8,';

function decodeSvgDataUrl(src: string | null): string {
  expect(src).not.toBeNull();
  const value = src as string;
  expect(value.startsWith(SVG_DATA_URL_PREFIX)).toBe(true);
  return decodeURIComponent(value.slice(SVG_DATA_URL_PREFIX.length));
}

function errorSourceText(root: ParentNode): string | null {
  return root.querySelector('.drawing-error-source code')?.textContent ?? null;
}

beforeEach(() => {
  document.documentElement.dataset.theme = 'dark';
  mermaidMock.initialize.mockReset();
  mermaidMock.render.mockReset();
  mermaidMock.render.mockResolvedValue({ svg: MERMAID_OK_SVG });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('DrawingView 四类绘图渲染与离线安全', () => {
  it('Mermaid：以严格配置调用本地 mermaid 并渲染为隔离的 data URL 图像', async () => {
    const source = readFixture('mermaid.mmd');
    const { container } = render(<DrawingView kind="mermaid" source={source} />);

    const image = await screen.findByRole('img', { name: 'Mermaid 图' });
    expect(mermaidMock.initialize).toHaveBeenCalledWith(
      expect.objectContaining({
        startOnLoad: false,
        securityLevel: 'strict',
        theme: 'base',
        imageLabels: false
      })
    );
    expect(mermaidMock.render).toHaveBeenCalledTimes(1);
    const [renderId, renderedSource] = mermaidMock.render.mock.calls[0] ?? [];
    expect(typeof renderId).toBe('string');
    expect(String(renderId)).toMatch(/^drawing-mermaid-/);
    expect(renderedSource).toContain('flowchart TD');

    const decoded = decodeSvgDataUrl(image.getAttribute('src'));
    expect(decoded).toMatch(/^<svg\b/);
    expect(decoded).toContain('viewBox="0 0 120 60"');
    expect(decoded).toContain('<rect');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(container.querySelectorAll('script, iframe, object, embed, link')).toHaveLength(0);
  });

  it('Mermaid：渲染输出经净化后才进入图像，脚本/事件/外链不会执行且不触发网络', async () => {
    const dirtyMermaidSvg = [
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" onload="window.__drawingXss = true">',
      '  <script>window.__drawingXss = true</script>',
      '  <a href="javascript:window.__drawingXss = true"><text x="1" y="8">hi</text></a>',
      '  <image href="https://evil.example/x.png"/>',
      '  <rect width="5" height="5" style="fill:url(https://evil.example/a)"/>',
      '</svg>'
    ].join('');
    mermaidMock.render.mockResolvedValueOnce({ svg: dirtyMermaidSvg });
    const fetchSpy = vi.fn(() => Promise.reject(new Error('network disabled')));
    vi.stubGlobal('fetch', fetchSpy);

    const { container } = render(<MermaidDiagram source={'flowchart TD\n  A --> B'} />);
    const image = await screen.findByRole('img', { name: 'Mermaid 图' });
    const decoded = decodeSvgDataUrl(image.getAttribute('src'));

    expect(decoded).not.toMatch(/<script/i);
    expect(decoded).not.toMatch(/\son[a-z]+\s*=/i);
    expect(decoded).not.toMatch(/javascript:/i);
    expect(decoded).not.toMatch(/<a\b/i);
    expect(decoded).not.toContain('evil.example');
    expect(decoded).not.toMatch(/<image\b/i);
    expect(decoded).toContain('<rect');
    expect((window as unknown as { __drawingXss?: boolean }).__drawingXss).toBeUndefined();
    expect(container.querySelectorAll('img')).toHaveLength(1);
    expect(image.getAttribute('src')).toMatch(/^data:image\/svg\+xml;charset=utf-8,/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('Mermaid：语法错误显示可读降级提示并保留源码文本', async () => {
    mermaidMock.render.mockRejectedValueOnce(new Error('Parse error on line 1'));
    const badSource = 'flowchart TD\n  A -->';
    render(<MermaidDiagram source={badSource} title="坏图" />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Mermaid 图渲染失败');
    expect(alert).toHaveTextContent('Parse error on line 1');
    expect(errorSourceText(alert)).toBe(badSource);
    expect(screen.getByText('坏图')).toBeInTheDocument();
    expect(screen.queryByRole('img')).toBeNull();
    expect(document.querySelectorAll('script')).toHaveLength(0);
  });

  it('Mermaid：主题切换时重新按当前令牌渲染', async () => {
    render(<DrawingView kind="mermaid" source={readFixture('mermaid.mmd')} />);
    await screen.findByRole('img', { name: 'Mermaid 图' });
    expect(mermaidMock.render).toHaveBeenCalledTimes(1);

    document.documentElement.dataset.theme = 'light';
    await waitFor(() => expect(mermaidMock.render).toHaveBeenCalledTimes(2));
    const image = await screen.findByRole('img', { name: 'Mermaid 图' });
    expect(decodeSvgDataUrl(image.getAttribute('src'))).toContain('<svg');
  });

  it('SVG：样例 fixture 经净化后以隔离的 data URL 图像渲染', () => {
    const source = readFixture('sample.svg');
    const { container } = render(<DrawingView kind="svg" source={source} />);

    const image = screen.getByRole('img', { name: 'SVG 图' });
    const decoded = decodeSvgDataUrl(image.getAttribute('src'));
    expect(decoded).toMatch(/^<svg\b/);
    expect(decoded).toContain('viewBox="0 0 200 120"');
    expect(decoded).toContain('示例图形');
    expect(decoded).toMatch(/<rect\b/);
    expect(decoded).toMatch(/<circle\b/);
    expect(decoded).toMatch(/<line\b/);
    expect(container.querySelectorAll('script, iframe, object, embed, link')).toHaveLength(0);
    expect(container.querySelector('[src^="http"], [href^="http"]')).toBeNull();
  });

  it('SVG：含脚本、事件属性或非 SVG 源码时拒绝渲染并显示降级提示', () => {
    const dirtySource = '<svg viewBox="0 0 10 10"><script>window.__svgXss = true</script></svg>';
    const { rerender } = render(<SvgDiagram source={dirtySource} />);

    let alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('SVG 图无法安全渲染');
    expect(errorSourceText(alert)).toBe(dirtySource);
    expect(screen.queryByRole('img')).toBeNull();

    const handlerSource = '<svg viewBox="0 0 10 10"><rect width="4" height="4" onload="window.__svgXss = true"/></svg>';
    rerender(<SvgDiagram source={handlerSource} />);
    alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('SVG 图无法安全渲染');
    expect(alert).toHaveTextContent('事件处理');
    expect(errorSourceText(alert)).toBe(handlerSource);
    expect(screen.queryByRole('img')).toBeNull();

    const notSvg = '<div>not svg</div>';
    rerender(<SvgDiagram source={notSvg} />);
    alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('SVG 图无法安全渲染');
    expect(errorSourceText(alert)).toBe(notSvg);
    expect(screen.queryByRole('img')).toBeNull();
    expect(document.querySelectorAll('script')).toHaveLength(0);
    expect((window as unknown as { __svgXss?: boolean }).__svgXss).toBeUndefined();
  });

  it('SVG：通过源码校验但内嵌远程 image 的外链在净化阶段被剥离', () => {
    const source =
      '<svg viewBox="0 0 10 10"><image href="https://evil.example/x.png"/><rect width="4" height="4"/></svg>';
    const { container } = render(<SvgDiagram source={source} />);

    const image = screen.getByRole('img', { name: 'SVG 图' });
    const decoded = decodeSvgDataUrl(image.getAttribute('src'));
    expect(decoded).not.toContain('evil.example');
    expect(decoded).not.toMatch(/<image\b/i);
    expect(decoded).toContain('<rect');
    expect(container.querySelectorAll('img[src^="http"]')).toHaveLength(0);
  });

  it('函数图：fixture 渲染为内联 SVG，包含网格、坐标轴、曲线与表达式图例', () => {
    const source = readFixture('function.json');
    const spec = parseFunctionGraphJson(source);
    const scene = buildFunctionGraphScene(spec);
    const { container } = render(<DrawingView kind="function" source={source} />);

    const chart = screen.getByRole('img', { name: spec.title ?? '函数图' });
    expect(chart.tagName.toLowerCase()).toBe('svg');
    expect(chart.getAttribute('viewBox')).toBe('0 0 480 320');
    expect(chart.querySelectorAll('polyline.drawing-curve').length).toBeGreaterThanOrEqual(
      scene.curves.filter((curve) => curve.segments.some((segment) => segment.length >= 2)).length
    );
    expect(chart.querySelectorAll('.drawing-grid').length).toBeGreaterThan(0);
    expect(chart.querySelectorAll('.drawing-axis').length).toBeGreaterThan(0);
    for (const curve of scene.curves) {
      expect(container).toHaveTextContent(curve.expression);
    }
    if (spec.title) {
      expect(container.querySelector('.drawing-caption')).toHaveTextContent(spec.title);
    }
    expect(chart.querySelector('script, foreignObject, image, a')).toBeNull();
    expect(container.querySelectorAll('img, script, iframe')).toHaveLength(0);
  });

  it('函数图：范围内没有可绘制点时显示空状态但仍保留坐标系', () => {
    const emptySource = JSON.stringify({ expressions: ['sqrt(x)'], xMin: -6, xMax: -1 });
    render(<FunctionGraphView source={emptySource} />);

    const chart = screen.getByRole('img', { name: '函数图' });
    expect(chart.tagName.toLowerCase()).toBe('svg');
    expect(chart.querySelectorAll('polyline.drawing-curve')).toHaveLength(0);
    expect(screen.getByText('当前范围内没有可绘制的点')).toBeInTheDocument();
    expect(screen.getByText('sqrt(x)')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('函数图：无效 JSON 或非法范围显示可读错误并保留源码', () => {
    const invalidRange = '{"title":"坏函数","expressions":["x^2"],"xMin":1,"xMax":-1}';
    const { rerender } = render(<FunctionGraphView source={invalidRange} />);
    let alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('函数图配置无效');
    expect(alert).toHaveTextContent('函数图 xMin 必须小于 xMax');
    expect(errorSourceText(alert)).toBe(invalidRange);
    expect(screen.queryByRole('img')).toBeNull();

    const badJson = '{not json';
    rerender(<FunctionGraphView source={badJson} title="坏 JSON" />);
    alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('函数图配置无效');
    expect(alert).toHaveTextContent('不是有效的 JSON');
    expect(errorSourceText(alert)).toBe(badJson);
    expect(screen.getByText('坏 JSON')).toBeInTheDocument();
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('几何图：fixture 渲染点、线段、圆与标签，并对齐坐标包围盒', () => {
    const source = readFixture('geometry.json');
    const spec = parseGeometryJson(source);
    const bounds = geometryBounds(spec);
    expect(bounds.xMin).toBeLessThan(bounds.xMax);

    const { container } = render(<DrawingView kind="geometry" source={source} />);
    const chart = screen.getByRole('img', { name: spec.title ?? '几何图' });
    expect(chart.tagName.toLowerCase()).toBe('svg');
    expect(chart.getAttribute('viewBox')).toBe('0 0 480 320');
    expect(chart.querySelectorAll('circle.drawing-point')).toHaveLength(spec.points.length);
    expect(chart.querySelectorAll('line.drawing-shape')).toHaveLength((spec.segments ?? []).length);
    expect(chart.querySelectorAll('circle.drawing-circle')).toHaveLength((spec.circles ?? []).length);

    const textContents = Array.from(chart.querySelectorAll('text')).map((node) => node.textContent);
    for (const point of spec.points) {
      expect(textContents).toContain(point.label ?? point.id);
    }
    for (const circle of spec.circles ?? []) {
      if (circle.label) {
        expect(textContents).toContain(circle.label);
      }
    }
    if (spec.title) {
      expect(container.querySelector('.drawing-caption')).toHaveTextContent(spec.title);
    }
    expect(chart.querySelector('script, foreignObject, image, a')).toBeNull();
    expect(container.querySelectorAll('img, script, iframe')).toHaveLength(0);
  });

  it('几何图：虚线样式、自定义标题与恶意标签文本均安全渲染', () => {
    const pointLabel = '<script>window.__geoXss = true</script>';
    const segmentLabel = '<img src=x onerror=alert(1)>';
    const source = serializeGeometrySpec({
      title: '规格标题',
      bounds: { xMin: -6, xMax: 6, yMin: -4, yMax: 4 },
      points: [
        { id: 'A', x: -3, y: -1, label: pointLabel },
        { id: 'B', x: 3, y: 2 }
      ],
      segments: [{ from: 'A', to: 'B', dashed: true, label: segmentLabel }],
      circles: [{ center: 'B', radius: 1.5, label: '圆B' }]
    });

    const { container } = render(<GeometryFigureView source={source} title="几何标题" />);
    const chart = screen.getByRole('img', { name: '几何标题' });
    const dashed = chart.querySelector('line.drawing-shape.drawing-shape-dashed');
    expect(dashed).not.toBeNull();
    expect(dashed?.getAttribute('stroke-dasharray')).toBe('7 5');
    expect(chart.querySelectorAll('circle.drawing-circle')).toHaveLength(1);
    expect(chart.querySelectorAll('circle.drawing-point')).toHaveLength(2);
    expect(container.querySelector('.drawing-caption')).toHaveTextContent('几何标题');
    expect(container.querySelectorAll('script, img')).toHaveLength(0);
    expect(container).toHaveTextContent(pointLabel);
    expect(container).toHaveTextContent(segmentLabel);
    expect(container).toHaveTextContent('圆B');
    expect((window as unknown as { __geoXss?: boolean }).__geoXss).toBeUndefined();
  });

  it('几何图：非法配置显示可读错误并保留源码', () => {
    const bad = '{"points":[]}';
    render(<GeometryFigureView source={bad} />);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('几何图配置无效');
    expect(errorSourceText(alert)).toBe(bad);
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('未知绘图类型显示安全降级提示而不崩溃', () => {
    render(<DrawingView kind={'unknown' as DrawingKind} source="whatever" />);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('不支持的绘图类型');
    expect(errorSourceText(alert)).toBe('whatever');
  });
});

describe('DrawingBlock 产物保存流程', () => {
  it('显示类型标签与标题；未启用保存或缺少 onSave 时不显示保存按钮', () => {
    const source = readFixture('sample.svg');
    const { container, rerender } = render(
      <DrawingBlock kind="svg" source={source} title="示例卡片" />
    );
    const figure = container.querySelector('figure.drawing-block');
    expect(figure).not.toBeNull();
    expect(figure).toHaveAttribute('data-drawing-kind', 'svg');
    expect(figure).toHaveTextContent('SVG 图');
    expect(figure).toHaveTextContent('示例卡片');
    expect(screen.queryByRole('button', { name: '保存为产物' })).toBeNull();

    rerender(<DrawingBlock kind="svg" source={source} canSave />);
    expect(screen.queryByRole('button', { name: '保存为产物' })).toBeNull();
  });

  it('点击保存传入 kind 与 source，保存中禁用按钮，成功后显示已保存状态', async () => {
    const source =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="5" height="5"/></svg>';
    let resolveSave: (() => void) | undefined;
    const onSave = vi.fn<(kind: DrawingKind, source: string) => Promise<void>>();
    onSave.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveSave = resolve;
        })
    );

    render(<DrawingBlock kind="svg" source={source} title="保存测试" canSave onSave={onSave} />);
    const button = screen.getByRole('button', { name: '保存为产物' });
    expect(button).toBeEnabled();

    fireEvent.click(button);
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith('svg', source);
    await waitFor(() => expect(button).toBeDisabled());
    expect(screen.getByText('保存中…')).toBeInTheDocument();
    expect(screen.queryByText('已保存为产物')).toBeNull();

    await act(async () => {
      resolveSave?.();
      await Promise.resolve();
    });
    expect(screen.getByText('已保存为产物')).toBeInTheDocument();
    await waitFor(() => expect(button).toBeEnabled());
    expect(button).toHaveTextContent('保存为产物');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('保存失败显示错误原因并允许再次保存成功', async () => {
    const source = JSON.stringify({
      expressions: ['x^2'],
      xMin: -2,
      xMax: 2,
      yMin: -1,
      yMax: 5,
      samples: 16
    });
    const onSave = vi.fn<(kind: DrawingKind, source: string) => Promise<void>>();
    onSave.mockRejectedValueOnce(new Error('磁盘已满')).mockResolvedValueOnce(undefined);

    render(<DrawingBlock kind="function" source={source} canSave onSave={onSave} />);
    const button = screen.getByRole('button', { name: '保存为产物' });
    fireEvent.click(button);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('保存失败：磁盘已满');
    expect(screen.queryByText('已保存为产物')).toBeNull();
    await waitFor(() => expect(button).toBeEnabled());

    fireEvent.click(button);
    expect(await screen.findByText('已保存为产物')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(onSave).toHaveBeenCalledTimes(2);
    expect(onSave).toHaveBeenLastCalledWith('function', source);
  });

  it('保存状态在切换绘图源码后重置', async () => {
    const firstSource = JSON.stringify({ expressions: ['x'], xMin: -1, xMax: 1, samples: 8 });
    const secondSource = JSON.stringify({ expressions: ['x^2'], xMin: -1, xMax: 1, samples: 8 });
    const onSave = vi.fn<(kind: DrawingKind, source: string) => Promise<void>>();
    onSave.mockResolvedValue(undefined);
    const { rerender } = render(
      <DrawingBlock kind="function" source={firstSource} canSave onSave={onSave} />
    );

    fireEvent.click(screen.getByRole('button', { name: '保存为产物' }));
    expect(await screen.findByText('已保存为产物')).toBeInTheDocument();

    rerender(<DrawingBlock kind="function" source={secondSource} canSave onSave={onSave} />);
    await waitFor(() => expect(screen.queryByText('已保存为产物')).toBeNull());
    expect(screen.getByRole('button', { name: '保存为产物' })).toBeEnabled();
  });
});

describe('绘图模块安全静态约束', () => {
  it('不直接写入 HTML、不动态执行代码、不发起网络请求', () => {
    const drawingDir = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '../../src/renderer/drawing'
    );
    const files = fs
      .readdirSync(drawingDir)
      .filter((name) => /\.(?:ts|tsx|css)$/.test(name))
      .sort();
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const content = fs.readFileSync(path.join(drawingDir, file), 'utf8');
      expect(content, file).not.toContain('dangerouslySetInnerHTML');
      expect(content, file).not.toMatch(/\.innerHTML\b/);
      expect(content, file).not.toMatch(/\bdocument\.write\s*\(/);
      expect(content, file).not.toMatch(/\beval\s*\(/);
      expect(content, file).not.toMatch(/\bnew Function\s*\(/);
      if (!file.endsWith('.css')) {
        expect(content, file).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|WebSocket\b/);
      }
    }
  });
});
