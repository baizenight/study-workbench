import type { AgentRuntimeTool, AgentRuntimeToolResult } from './agent-runtime';
import {
  ARTIFACT_KINDS,
  MAX_ARTIFACT_TITLE_LENGTH,
  isArtifactKind,
  type ArtifactKind,
  type SaveArtifactResult
} from '../../shared/artifacts';
import type { ChatScope } from '../../shared/chat';
import {
  DrawingInputError,
  MAX_DRAWING_SOURCE_LENGTH,
  parseFunctionGraphSpec,
  parseGeometrySpec,
  serializeFunctionGraphSpec,
  serializeGeometrySpec,
  validateDrawingSource,
  type DrawingKind
} from '../../shared/drawings';
import {
  isToolPermissionEnabled,
  normalizeTools,
  type Preset,
  type ToolPermissions
} from '../../shared/presets';
import type { Skill } from '../../shared/skills';
import { validateSvgForStorage } from './svg-safety';
import {
  buildSkillToolDescription,
  buildSkillToolResult,
  skillToolName
} from './skill-prompt';

export const BUILTIN_TOOL_NAMES = Object.freeze({
  drawMermaid: 'draw_mermaid',
  drawSvg: 'draw_svg',
  drawFunction: 'draw_function',
  drawGeometry: 'draw_geometry',
  saveArtifact: 'save_artifact'
} as const);

/**
 * 内置工具对产物仓库的最小依赖，避免与具体持久化实现强耦合。
 */
export interface ArtifactToolStore {
  save(
    scope: ChatScope,
    input: { title: string; kind: ArtifactKind; content: string }
  ): Promise<SaveArtifactResult>;
}

export interface CreateBuiltinToolsOptions {
  scope: ChatScope;
  permissions?: ToolPermissions | unknown;
  artifactStore?: ArtifactToolStore;
}

/**
 * 用比正文中任意反引号连续段更长的围栏包裹内容，确保代码块不会被正文提前闭合。
 */
function fenced(language: string, body: string): string {
  const normalizedBody = body.replace(/\r\n?/g, '\n').replace(/\n+$/g, '');
  const runs = normalizedBody.match(/`+/g) ?? [];
  const longestRun = runs.reduce((longest, run) => Math.max(longest, run.length), 0);
  const fence = '`'.repeat(Math.max(3, longestRun + 1));
  return `\n\n${fence}${language}\n${normalizedBody}\n${fence}\n\n`;
}

/**
 * 绘图源码统一经共享校验器校验并取回规范化（去除首尾空白）后的源码。
 */
function validatedSource(kind: DrawingKind, rawSource: unknown): string {
  const normalized = validateDrawingSource(kind, rawSource);
  if (kind !== 'svg') return normalized;
  try {
    return validateSvgForStorage(normalized);
  } catch (error) {
    throw new DrawingInputError(
      error instanceof Error && error.message.trim().length > 0
        ? error.message
        : 'SVG 产物包含不安全或不合法内容'
    );
  }
}

function inputRecord(input: unknown): Record<string, unknown> | null {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return null;
  return input as Record<string, unknown>;
}

function createDrawMermaidTool(): AgentRuntimeTool {
  return {
    name: BUILTIN_TOOL_NAMES.drawMermaid,
    description:
      '当用户需要流程图、时序图、状态图、类图或思维导图等结构化图表时调用此工具。必须提供合法的 Mermaid 源码（source），不要包含脚本或 HTML；生成结果会自动显示在回答中，无需在正文中重复粘贴源码。',
    inputSchema: {
      type: 'object',
      properties: {
        source: {
          type: 'string',
          minLength: 1,
          maxLength: MAX_DRAWING_SOURCE_LENGTH,
          description: '合法的 Mermaid 图表源码，例如 "graph TD\\n  A[开始] --> B[结束]"。'
        },
        title: {
          type: 'string',
          minLength: 1,
          description: '可选的图表标题，仅用于说明。'
        }
      },
      required: ['source'],
      additionalProperties: false
    },
    async execute(input: unknown): Promise<AgentRuntimeToolResult> {
      const record = inputRecord(input);
      const rawSource = record ? record.source : undefined;
      const source = validatedSource('mermaid', rawSource);
      return {
        output: { ok: true, kind: 'mermaid', note: '已生成 Mermaid 图并显示在回答中。' },
        displayMarkdown: fenced('mermaid', source)
      };
    }
  };
}

function createDrawSvgTool(): AgentRuntimeTool {
  return {
    name: BUILTIN_TOOL_NAMES.drawSvg,
    description:
      '当需要精确的矢量插图、示意图或 Mermaid 无法表达的图形时调用此工具。必须提供自包含且安全的 SVG 源码（source）：禁止 script、事件处理属性、外部资源或脚本链接；生成结果会自动显示在回答中，无需在正文中重复粘贴源码。',
    inputSchema: {
      type: 'object',
      properties: {
        source: {
          type: 'string',
          minLength: 1,
          maxLength: MAX_DRAWING_SOURCE_LENGTH,
          description: '完整且自包含的安全 SVG 源码，必须包含 <svg> 根元素且不含脚本。'
        }
      },
      required: ['source'],
      additionalProperties: false
    },
    async execute(input: unknown): Promise<AgentRuntimeToolResult> {
      const record = inputRecord(input);
      const rawSource = record ? record.source : undefined;
      const source = validatedSource('svg', rawSource);
      return {
        output: { ok: true, kind: 'svg', note: '已生成 SVG 图并显示在回答中。' },
        displayMarkdown: fenced('svg', source)
      };
    }
  };
}

function createDrawFunctionTool(): AgentRuntimeTool {
  return {
    name: BUILTIN_TOOL_NAMES.drawFunction,
    description:
      '当需要绘制一元函数图像（比较函数、展示单调性、极值或交点）时调用此工具。传入 FunctionGraphSpec：expressions 为 1 至 6 个关于 x 的表达式，xMin 与 xMax 必填，可选 yMin、yMax 与 samples；生成结果会自动显示在回答中，无需手写坐标表。',
    inputSchema: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          maxLength: 120,
          description: '可选：函数图标题。'
        },
        expressions: {
          type: 'array',
          items: { type: 'string', minLength: 1, maxLength: 120 },
          minItems: 1,
          maxItems: 6,
          description: '关于 x 的函数表达式列表（1 至 6 个），例如 ["x^2", "2*x+1"]。'
        },
        xMin: {
          type: 'number',
          minimum: -1000000,
          maximum: 1000000,
          description: 'x 轴显示范围最小值。'
        },
        xMax: {
          type: 'number',
          minimum: -1000000,
          maximum: 1000000,
          description: 'x 轴显示范围最大值，必须大于 xMin。'
        },
        yMin: {
          type: 'number',
          minimum: -1000000,
          maximum: 1000000,
          description: '可选：y 轴显示范围最小值，必须与 yMax 同时提供。'
        },
        yMax: {
          type: 'number',
          minimum: -1000000,
          maximum: 1000000,
          description: '可选：y 轴显示范围最大值，必须与 yMin 同时提供且大于 yMin。'
        },
        samples: {
          type: 'integer',
          minimum: 8,
          maximum: 400,
          description: '可选：每个函数的采样点数量（8 至 400），越大曲线越平滑。'
        }
      },
      required: ['expressions', 'xMin', 'xMax'],
      additionalProperties: false
    },
    async execute(input: unknown): Promise<AgentRuntimeToolResult> {
      const spec = parseFunctionGraphSpec(input);
      const serialized = serializeFunctionGraphSpec(spec);
      return {
        output: { ok: true, kind: 'function', note: '已生成函数图并显示在回答中。' },
        displayMarkdown: fenced('function', serialized)
      };
    }
  };
}

function createDrawGeometryTool(): AgentRuntimeTool {
  return {
    name: BUILTIN_TOOL_NAMES.drawGeometry,
    description:
      '当需要绘制平面几何图形（三角形、圆、辅助线等）时调用此工具。传入 GeometrySpec：points 定义带唯一 id 与坐标的点，segments 通过点 id（from/to）连接线段，circles 通过圆心点 id（center）与半径定义圆，可选 title 与 bounds；生成结果会自动显示在回答中，无需在正文中重复粘贴。',
    inputSchema: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          maxLength: 120,
          description: '可选：几何图标题。'
        },
        bounds: {
          type: 'object',
          properties: {
            xMin: { type: 'number', minimum: -1000000, maximum: 1000000 },
            xMax: { type: 'number', minimum: -1000000, maximum: 1000000 },
            yMin: { type: 'number', minimum: -1000000, maximum: 1000000 },
            yMax: { type: 'number', minimum: -1000000, maximum: 1000000 }
          },
          required: ['xMin', 'xMax', 'yMin', 'yMax'],
          additionalProperties: false,
          description: '可选：坐标系的显示边界，需满足 xMin < xMax 且 yMin < yMax。'
        },
        points: {
          type: 'array',
          minItems: 1,
          maxItems: 80,
          items: {
            type: 'object',
            properties: {
              id: {
                type: 'string',
                pattern: '^[A-Za-z][A-Za-z0-9_]{0,31}$',
                description: '点的唯一标识，以字母开头，可含字母、数字、下划线。'
              },
              x: { type: 'number', minimum: -1000000, maximum: 1000000 },
              y: { type: 'number', minimum: -1000000, maximum: 1000000 },
              label: { type: 'string', maxLength: 60 }
            },
            required: ['id', 'x', 'y'],
            additionalProperties: false
          },
          description: '点列表；每个点必须包含唯一 id、横坐标 x 与纵坐标 y，可选 label。'
        },
        segments: {
          type: 'array',
          maxItems: 120,
          items: {
            type: 'object',
            properties: {
              from: { type: 'string', minLength: 1, description: '起点 id，必须存在于 points 中。' },
              to: { type: 'string', minLength: 1, description: '终点 id，必须存在于 points 中。' },
              label: { type: 'string', maxLength: 60 },
              dashed: { type: 'boolean' }
            },
            required: ['from', 'to'],
            additionalProperties: false
          },
          description: '可选：线段列表，from 与 to 必须引用已定义且不同的点的 id。'
        },
        circles: {
          type: 'array',
          maxItems: 40,
          items: {
            type: 'object',
            properties: {
              center: {
                type: 'string',
                minLength: 1,
                description: '圆心：points 中某个点的 id。'
              },
              radius: {
                type: 'number',
                exclusiveMinimum: 0,
                maximum: 1000000,
                description: '半径，必须为正数。'
              },
              label: { type: 'string', maxLength: 60 }
            },
            required: ['center', 'radius'],
            additionalProperties: false
          },
          description: '可选：圆列表，center 引用 points 中的点 id。'
        }
      },
      required: ['points'],
      additionalProperties: false
    },
    async execute(input: unknown): Promise<AgentRuntimeToolResult> {
      const spec = parseGeometrySpec(input);
      const serialized = serializeGeometrySpec(spec);
      return {
        output: { ok: true, kind: 'geometry', note: '已生成几何图并显示在回答中。' },
        displayMarkdown: fenced('geometry', serialized)
      };
    }
  };
}

function failureDetail(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) return error.message.trim();
  if (typeof error === 'string' && error.trim().length > 0) return error.trim();
  return '未知错误';
}

function createSaveArtifactTool(
  scope: ChatScope,
  artifactStore: ArtifactToolStore
): AgentRuntimeTool {
  return {
    name: BUILTIN_TOOL_NAMES.saveArtifact,
    description:
      '当用户明确要求把绘图、笔记或其他生成内容保存为工作区产物文件时调用此工具。传入非空 title、kind（markdown、mermaid、svg、function 或 geometry）与完整 content；只能写入工作区产物目录，不允许指定路径、访问文件系统或执行代码。保存后返回文件名，并自动在回答中给出保存提示。',
    inputSchema: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          minLength: 1,
          maxLength: MAX_ARTIFACT_TITLE_LENGTH,
          description: '产物标题（非空），用于生成安全的文件名。'
        },
        kind: {
          type: 'string',
          enum: [...ARTIFACT_KINDS],
          description: '产物类型：markdown、mermaid、svg、function 或 geometry。'
        },
        content: {
          type: 'string',
          minLength: 1,
          description: '要保存的完整文本内容（非空），按所选类型原样保存。'
        }
      },
      required: ['title', 'kind', 'content'],
      additionalProperties: false
    },
    async execute(input: unknown): Promise<AgentRuntimeToolResult> {
      const record = inputRecord(input);
      if (!record) {
        throw new Error('保存产物文件失败：输入必须是对象');
      }

      const rawTitle = record.title;
      if (typeof rawTitle !== 'string' || rawTitle.trim().length === 0) {
        throw new Error('保存产物文件失败：标题必须是非空字符串');
      }
      if (rawTitle.trim().length > MAX_ARTIFACT_TITLE_LENGTH) {
        throw new Error(`保存产物文件失败：标题不能超过 ${MAX_ARTIFACT_TITLE_LENGTH} 个字符`);
      }
      const rawKind = record.kind;
      if (!isArtifactKind(rawKind)) {
        throw new Error('保存产物文件失败：不支持的产物类型');
      }
      const rawContent = record.content;
      if (typeof rawContent !== 'string' || rawContent.trim().length === 0) {
        throw new Error('保存产物文件失败：内容必须是非空字符串');
      }

      let saved: SaveArtifactResult;
      try {
        saved = await artifactStore.save(scope, {
          title: rawTitle,
          kind: rawKind,
          content: rawContent
        });
      } catch (error) {
        if (error instanceof DrawingInputError) throw error;
        throw new Error(`保存产物文件失败：${failureDetail(error)}`);
      }

      const { fileName, title, kind } = saved.artifact;
      return {
        output: { ok: true, fileName, title, kind },
        displayMarkdown: `\n\n> 已保存为产物文件：\`${fileName}\`\n\n`
      };
    }
  };
}

/**
 * 按归一化后的工具权限组装本次对话可用的内置工具。
 * 绘图工具仅在 drawing 开启时提供；产物保存仅在 artifact-write 开启且注入了产物仓库时提供。
 */
export function createBuiltinTools(options: CreateBuiltinToolsOptions): AgentRuntimeTool[] {
  const permissions = normalizeTools(options.permissions);
  const tools: AgentRuntimeTool[] = [];

  if (isToolPermissionEnabled(permissions, 'drawing')) {
    tools.push(
      createDrawMermaidTool(),
      createDrawSvgTool(),
      createDrawFunctionTool(),
      createDrawGeometryTool()
    );
  }
  if (isToolPermissionEnabled(permissions, 'artifact-write') && options.artifactStore) {
    tools.push(createSaveArtifactTool(options.scope, options.artifactStore));
  }

  return tools;
}

export interface CreateSkillToolsOptions {
  skills?: readonly Skill[];
  preset?: Preset | null;
  permissions?: ToolPermissions | unknown;
}

/** 仅当存在预设且预设启用至少一项工具时提供已启用自动技巧工具（fail-closed）。 */
export function createSkillTools(options: CreateSkillToolsOptions): AgentRuntimeTool[] {
  if (!options.preset) return [];
  if (normalizeTools(options.permissions).length === 0) return [];
  const builtinNames: ReadonlySet<string> = new Set(Object.values(BUILTIN_TOOL_NAMES));
  const used = new Set<string>();
  const tools: AgentRuntimeTool[] = [];
  for (const skill of options.skills ?? []) {
    if (!skill.enabled || skill.trigger !== 'auto') continue;
    const name = skillToolName(skill);
    if (used.has(name) || builtinNames.has(name)) continue;
    used.add(name);
    tools.push({
      name,
      description: buildSkillToolDescription(skill),
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      execute: async () => ({ output: buildSkillToolResult(skill, options.preset) })
    });
  }
  return tools;
}

export function createRuntimeTools(
  options: CreateBuiltinToolsOptions & CreateSkillToolsOptions
): AgentRuntimeTool[] {
  return [...createBuiltinTools(options), ...createSkillTools(options)];
}
