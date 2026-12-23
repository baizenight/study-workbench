import { describe, expect, it, vi } from 'vitest';
import type { AgentRuntimeTool, AgentRuntimeToolResult } from '../../src/main/backend/agent-runtime';
import {
  BUILTIN_TOOL_NAMES,
  createBuiltinTools,
  type ArtifactToolStore
} from '../../src/main/backend/builtin-tools';
import type { ArtifactKind, ArtifactSummary, SaveArtifactResult } from '../../src/shared/artifacts';
import type { ChatScope } from '../../src/shared/chat';
import { ALL_TOOL_PERMISSIONS } from '../../src/shared/tool-permissions';
import {
  DrawingInputError,
  parseFunctionGraphSpec,
  parseGeometrySpec,
  serializeFunctionGraphSpec,
  serializeGeometrySpec
} from '../../src/shared/drawings';

const SCOPE: ChatScope = { mode: 'exam', workspaceId: 'ws-1' };

const MERMAID_SOURCE = 'graph TD\n  A[开始] --> B[结束]';
const SVG_SOURCE =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" fill="none" stroke="black"/></svg>';

const FUNCTION_SPEC = {
  title: '二次函数与直线',
  expressions: ['x^2', '2*x + 1'],
  xMin: -5,
  xMax: 5,
  yMin: -2,
  yMax: 10,
  samples: 240
};

const GEOMETRY_SPEC = {
  title: '直角三角形',
  bounds: { xMin: -1, xMax: 6, yMin: -1, yMax: 5 },
  points: [
    { id: 'A', x: 0, y: 0, label: 'A' },
    { id: 'B', x: 4, y: 0 },
    { id: 'C', x: 0, y: 3, label: 'C' }
  ],
  segments: [
    { from: 'A', to: 'B' },
    { from: 'B', to: 'C', dashed: true },
    { from: 'C', to: 'A', label: 'c' }
  ],
  circles: [{ center: 'A', radius: 1, label: 'r' }]
};

function createSavedResult(fileName: string, title: string, kind: ArtifactKind): SaveArtifactResult {
  const artifact: ArtifactSummary = {
    fileName,
    title,
    kind,
    sizeBytes: 128,
    updatedAt: '2026-12-23T10:00:00.000Z'
  };
  return { artifact, snapshot: { artifacts: [artifact] } };
}

function createFakeStore(fileName = 'note.md', title = '笔记', kind: ArtifactKind = 'markdown') {
  const save = vi.fn(
    async (
      _scope: ChatScope,
      _input: { title: string; kind: ArtifactKind; content: string }
    ): Promise<SaveArtifactResult> => createSavedResult(fileName, title, kind)
  );
  const store: ArtifactToolStore = { save };
  return { store, save };
}

function toolByName(tools: readonly AgentRuntimeTool[], name: string): AgentRuntimeTool {
  const tool = tools.find((candidate) => candidate.name === name);
  if (!tool) throw new Error(`未找到工具：${name}`);
  return tool;
}

function createTools(
  overrides: Partial<Parameters<typeof createBuiltinTools>[0]> = {}
): AgentRuntimeTool[] {
  return createBuiltinTools({
    scope: SCOPE,
    permissions: ALL_TOOL_PERMISSIONS,
    ...overrides
  });
}

function displayOf(result: AgentRuntimeToolResult): string {
  return result.displayMarkdown ?? '';
}

function captureGroup1(pattern: RegExp, text: string): string {
  const match = pattern.exec(text);
  expect(match).not.toBeNull();
  const value = match?.[1];
  if (value === undefined) throw new Error('未匹配到预期的捕获分组');
  return value;
}

describe('BUILTIN_TOOL_NAMES', () => {
  it('声明 5 个内置工具名', () => {
    expect(BUILTIN_TOOL_NAMES).toEqual({
      drawMermaid: 'draw_mermaid',
      drawSvg: 'draw_svg',
      drawFunction: 'draw_function',
      drawGeometry: 'draw_geometry',
      saveArtifact: 'save_artifact'
    });
  });
});

describe('createBuiltinTools 权限门控', () => {
  it('默认权限且提供产物仓库时返回全部 5 个工具，名称唯一', () => {
    const { store } = createFakeStore();
    const tools = createTools({ artifactStore: store });

    expect(tools.map((tool) => tool.name)).toEqual([
      'draw_mermaid',
      'draw_svg',
      'draw_function',
      'draw_geometry',
      'save_artifact'
    ]);
    expect(new Set(tools.map((tool) => tool.name)).size).toBe(5);
  });

  it('每个工具都有非空描述与闭合的 object 输入 JSON Schema', () => {
    const { store } = createFakeStore();
    const tools = createTools({ artifactStore: store });

    for (const tool of tools) {
      expect(tool.description.trim().length).toBeGreaterThan(10);
      expect(tool.inputSchema).toMatchObject({
        type: 'object',
        additionalProperties: false
      });
      expect(Array.isArray(tool.inputSchema.required)).toBe(true);
      expect(tool.inputSchema.properties).toBeTypeOf('object');
    }

    const mermaid = toolByName(tools, 'draw_mermaid');
    expect(mermaid.inputSchema.required).toContain('source');
    expect((mermaid.inputSchema.properties as Record<string, { type?: string }>).source?.type).toBe(
      'string'
    );
    expect(mermaid.description).toContain('Mermaid');
    expect(mermaid.description).toContain('自动');

    const svg = toolByName(tools, 'draw_svg');
    expect(svg.description).toContain('SVG');
    expect(svg.inputSchema.required).toEqual(['source']);

    const fn = toolByName(tools, 'draw_function');
    expect(fn.inputSchema.required).toEqual(
      expect.arrayContaining(['expressions', 'xMin', 'xMax'])
    );
    const fnProps = fn.inputSchema.properties as Record<
      string,
      { type?: string; minItems?: number; maxItems?: number }
    >;
    expect(fnProps.expressions).toMatchObject({ type: 'array', minItems: 1, maxItems: 6 });
    expect(fn.description).toContain('函数');

    const geometry = toolByName(tools, 'draw_geometry');
    expect(geometry.inputSchema.required).toEqual(['points']);
    expect(geometry.description).toContain('几何');

    const save = toolByName(tools, 'save_artifact');
    expect(save.inputSchema.required).toEqual(
      expect.arrayContaining(['title', 'kind', 'content'])
    );
    expect(save.description).toContain('产物');
  });

  it('未启用 drawing 时不提供任何绘图工具，仅保留 save_artifact', () => {
    const { store } = createFakeStore();
    const tools = createTools({ permissions: ['artifact-write'], artifactStore: store });

    expect(tools.map((tool) => tool.name)).toEqual(['save_artifact']);
  });

  it('未启用 drawing 且未提供产物仓库时返回空数组', () => {
    expect(createTools({ permissions: ['artifact-write'] })).toEqual([]);
  });

  it('未启用 artifact-write 时不提供 save_artifact，即使提供了产物仓库', () => {
    const { store } = createFakeStore();
    const tools = createTools({ permissions: ['drawing'], artifactStore: store });

    expect(tools.map((tool) => tool.name)).toEqual([
      'draw_mermaid',
      'draw_svg',
      'draw_function',
      'draw_geometry'
    ]);
  });

  it('未提供产物仓库时省略 save_artifact，即使 artifact-write 启用', () => {
    const tools = createTools({ permissions: ['drawing', 'artifact-write'] });

    expect(tools.map((tool) => tool.name)).toEqual([
      'draw_mermaid',
      'draw_svg',
      'draw_function',
      'draw_geometry'
    ]);
  });

  it('drawing 与 artifact-write 均未启用时返回空数组', () => {
    const { store } = createFakeStore();
    const tools = createTools({
      permissions: [],
      artifactStore: store
    });

    expect(tools).toEqual([]);
  });

  it('按预设 tools 启用列表门控；缺失列表默认全关，非法权限抛出工具权限无效', () => {
    const { store } = createFakeStore();
    const names = (permissions: unknown) =>
      createTools({ permissions, artifactStore: store }).map((tool) => tool.name);

    expect(names(undefined)).toEqual([]);
    expect(names(null)).toEqual([]);
    expect(names(['library-search'])).toEqual([]);
    expect(names(['artifact-write'])).toEqual(['save_artifact']);
    expect(names(['drawing'])).toEqual([
      'draw_mermaid',
      'draw_svg',
      'draw_function',
      'draw_geometry'
    ]);
    expect(names(['library-search', 'drawing', 'artifact-write'])).toHaveLength(5);
    expect(() => names({ drawing: 'no', artifactWrite: 0 })).toThrow('工具权限无效');
    expect(() => names('drawing')).toThrow('工具权限无效');
    expect(() => names(['unknown-tool'])).toThrow('工具权限无效');
    expect(() => names([42])).toThrow('工具权限无效');
  });
});

describe('draw_mermaid', () => {
  function mermaidTool(): AgentRuntimeTool {
    return toolByName(createTools({ permissions: ['drawing'] }), 'draw_mermaid');
  }

  it('返回 ok 输出与 mermaid 围栏的 displayMarkdown', async () => {
    const result = await mermaidTool().execute({ source: MERMAID_SOURCE });

    expect(result.output).toEqual({
      ok: true,
      kind: 'mermaid',
      note: '已生成 Mermaid 图并显示在回答中。'
    });
    expect(result.displayMarkdown).toBe(`\n\n\`\`\`mermaid\n${MERMAID_SOURCE}\n\`\`\`\n\n`);
  });

  it('接受可选的 title 字段', async () => {
    const result = await mermaidTool().execute({ source: MERMAID_SOURCE, title: '流程图' });

    expect(result.output).toMatchObject({ ok: true, kind: 'mermaid' });
    expect(displayOf(result)).toContain(MERMAID_SOURCE);
  });

  it('源码为空、缺失或输入不是对象时抛出 DrawingInputError', async () => {
    const tool = mermaidTool();
    await expect(tool.execute({ source: '' })).rejects.toBeInstanceOf(DrawingInputError);
    await expect(tool.execute({})).rejects.toBeInstanceOf(DrawingInputError);
    await expect(tool.execute({ source: 42 })).rejects.toBeInstanceOf(DrawingInputError);
    await expect(tool.execute(null)).rejects.toBeInstanceOf(DrawingInputError);
  });

  it('源码包含三反引号时使用更长的围栏，避免提前闭合代码块', async () => {
    const source = 'graph TD\n  A["```"] --> B[结束]';
    const result = await mermaidTool().execute({ source });
    const markdown = displayOf(result);

    const opening = /^\n\n(`{3,})mermaid\n/.exec(markdown);
    expect(opening).not.toBeNull();
    const fence = captureGroup1(/^\n\n(`{3,})mermaid\n/, markdown);
    expect(fence.length).toBe(4);
    expect(markdown).toContain(source);
    expect(markdown.endsWith(`\n${fence}\n\n`)).toBe(true);
  });
});

describe('draw_svg', () => {
  function svgTool(): AgentRuntimeTool {
    return toolByName(createTools({ permissions: ['drawing'] }), 'draw_svg');
  }

  it('返回 ok 输出与 svg 围栏的 displayMarkdown', async () => {
    const result = await svgTool().execute({ source: SVG_SOURCE });

    expect(result.output).toEqual({
      ok: true,
      kind: 'svg',
      note: '已生成 SVG 图并显示在回答中。'
    });
    expect(displayOf(result)).toContain('```svg\n');
    expect(displayOf(result)).toContain(SVG_SOURCE);
  });

  it('拒绝含 script 的 SVG 并抛出 DrawingInputError', async () => {
    const malicious = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';

    await expect(svgTool().execute({ source: malicious })).rejects.toBeInstanceOf(
      DrawingInputError
    );
  });

  it('缺少 source 时抛出 DrawingInputError', async () => {
    await expect(svgTool().execute({})).rejects.toBeInstanceOf(DrawingInputError);
  });
});

describe('draw_function', () => {
  function functionTool(): AgentRuntimeTool {
    return toolByName(createTools({ permissions: ['drawing'] }), 'draw_function');
  }

  it('规范化函数规格并以 function 围栏输出可解析 JSON', async () => {
    const result = await functionTool().execute(FUNCTION_SPEC);
    const markdown = displayOf(result);

    expect(result.output).toEqual({
      ok: true,
      kind: 'function',
      note: '已生成函数图并显示在回答中。'
    });
    const body = captureGroup1(/^\n\n```function\n([\s\S]*)\n```\n\n$/, markdown);
    expect(body).toBe(serializeFunctionGraphSpec(parseFunctionGraphSpec(FUNCTION_SPEC)));
    expect(JSON.parse(body)).toMatchObject({
      expressions: ['x^2', '2*x + 1'],
      xMin: -5,
      xMax: 5
    });
  });

  it('接受仅含必填字段的规格', async () => {
    const spec = { expressions: ['sin(x)'], xMin: 0, xMax: 6.28 };
    const result = await functionTool().execute(spec);
    const body = captureGroup1(/```function\n([\s\S]*)\n```/, displayOf(result));
    expect(JSON.parse(body)).toMatchObject({ expressions: ['sin(x)'], xMin: 0, xMax: 6.28 });
  });

  it('空表达式列表、缺少边界或非对象输入时抛出 DrawingInputError', async () => {
    const tool = functionTool();
    await expect(
      tool.execute({ expressions: [], xMin: -1, xMax: 1 })
    ).rejects.toBeInstanceOf(DrawingInputError);
    await expect(tool.execute({ expressions: ['x^2'], xMin: 0 })).rejects.toBeInstanceOf(
      DrawingInputError
    );
    await expect(tool.execute(null)).rejects.toBeInstanceOf(DrawingInputError);
  });
});

describe('draw_geometry', () => {
  function geometryTool(): AgentRuntimeTool {
    return toolByName(createTools({ permissions: ['drawing'] }), 'draw_geometry');
  }

  it('规范化几何规格并以 geometry 围栏输出可解析 JSON', async () => {
    const result = await geometryTool().execute(GEOMETRY_SPEC);
    const markdown = displayOf(result);

    expect(result.output).toEqual({
      ok: true,
      kind: 'geometry',
      note: '已生成几何图并显示在回答中。'
    });
    const body = captureGroup1(/^\n\n```geometry\n([\s\S]*)\n```\n\n$/, markdown);
    expect(body).toBe(serializeGeometrySpec(parseGeometrySpec(GEOMETRY_SPEC)));
    expect(JSON.parse(body)).toMatchObject({
      points: [{ id: 'A', x: 0, y: 0, label: 'A' }, { id: 'B', x: 4, y: 0 }, { id: 'C', x: 0, y: 3, label: 'C' }]
    });
  });

  it('接受仅含 points 的最小规格', async () => {
    const spec = { points: [{ id: 'O', x: 0, y: 0 }] };
    const result = await geometryTool().execute(spec);
    const body = captureGroup1(/```geometry\n([\s\S]*)\n```/, displayOf(result));
    expect(JSON.parse(body)).toMatchObject({ points: [{ id: 'O', x: 0, y: 0 }] });
  });

  it('线段引用不存在的点时抛出 DrawingInputError', async () => {
    const broken = {
      points: [
        { id: 'A', x: 0, y: 0 },
        { id: 'B', x: 1, y: 1 }
      ],
      segments: [{ from: 'A', to: 'Z' }]
    };

    await expect(geometryTool().execute(broken)).rejects.toBeInstanceOf(DrawingInputError);
  });

  it('圆心引用不存在的点时抛出 DrawingInputError', async () => {
    const broken = {
      points: [{ id: 'A', x: 0, y: 0 }],
      circles: [{ center: 'Z', radius: 1 }]
    };

    await expect(geometryTool().execute(broken)).rejects.toBeInstanceOf(DrawingInputError);
  });

  it('缺少 points 或非对象输入时抛出 DrawingInputError', async () => {
    const tool = geometryTool();
    await expect(tool.execute({})).rejects.toBeInstanceOf(DrawingInputError);
    await expect(tool.execute(null)).rejects.toBeInstanceOf(DrawingInputError);
  });
});

describe('save_artifact', () => {
  function saveTool(store: ArtifactToolStore): AgentRuntimeTool {
    return toolByName(createTools({ artifactStore: store }), 'save_artifact');
  }

  it('将 scope 与输入原样委派给产物仓库，并返回文件名与保存提示', async () => {
    const { store, save } = createFakeStore('二次函数笔记.md', '二次函数笔记', 'markdown');
    const input = {
      title: '二次函数笔记',
      kind: 'markdown',
      content: '# 二次函数\n\n顶点式与图像性质'
    };

    const result = await saveTool(store).execute(input);

    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(SCOPE, input);
    expect(result.output).toEqual({
      ok: true,
      fileName: '二次函数笔记.md',
      title: '二次函数笔记',
      kind: 'markdown'
    });
    const markdown = displayOf(result);
    expect(markdown).toContain('已保存为产物文件');
    expect(markdown).toContain('`二次函数笔记.md`');
  });

  it('接受全部产物类型并原样传递 kind 与内容', async () => {
    const kinds: ArtifactKind[] = ['markdown', 'mermaid', 'svg', 'function', 'geometry'];
    for (const kind of kinds) {
      const { store, save } = createFakeStore(`file.${kind}`, '标题', kind);
      const input = { title: '标题', kind, content: `内容-${kind}` };

      const result = await saveTool(store).execute(input);

      expect(save).toHaveBeenCalledWith(SCOPE, input);
      expect(result.output).toEqual({
        ok: true,
        fileName: `file.${kind}`,
        title: '标题',
        kind
      });
    }
  });

  it('标题为空、类型未知或内容为空时拒绝且不调用产物仓库', async () => {
    const { store, save } = createFakeStore();
    const tool = saveTool(store);

    await expect(tool.execute({ title: '', kind: 'markdown', content: 'x' })).rejects.toThrow(
      /标题/
    );
    await expect(tool.execute({ title: '   ', kind: 'markdown', content: 'x' })).rejects.toThrow(
      /标题/
    );
    await expect(tool.execute({ title: 123, kind: 'markdown', content: 'x' })).rejects.toThrow(
      /标题/
    );
    await expect(tool.execute({ title: 't', kind: 'pdf', content: 'x' })).rejects.toThrow(
      /类型/
    );
    await expect(tool.execute({ title: 't', kind: 'markdown', content: '' })).rejects.toThrow(
      /内容/
    );
    await expect(
      tool.execute({ title: 't', kind: 'markdown', content: '   ' })
    ).rejects.toThrow(/内容/);
    await expect(tool.execute({ title: 't', kind: 'markdown' })).rejects.toThrow(/内容/);
    await expect(tool.execute(null)).rejects.toThrow(/输入/);
    expect(save).not.toHaveBeenCalled();
  });

  it('产物仓库拒绝时抛出带中文上下文的错误', async () => {
    const store: ArtifactToolStore = {
      save: vi.fn(async () => {
        throw new Error('工作区不可写');
      })
    };

    await expect(
      saveTool(store).execute({ title: '笔记', kind: 'markdown', content: '正文' })
    ).rejects.toThrow(/保存产物文件失败.*工作区不可写/);
  });
});
