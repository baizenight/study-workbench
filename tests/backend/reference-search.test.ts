import { describe, expect, it } from 'vitest';
import type { LibraryEntry } from '../../src/shared/library';
import type { DigestSegment } from '../../src/shared/reference-segments';
import {
  extractQueryTerms,
  searchMaterialSources,
  type MaterialSource
} from '../../src/main/backend/reference-search';
import {
  createRetrievalTurn,
  type ReferenceTriggerResult
} from '../../src/main/backend/reference-retrieval';
import { ReferenceRetrievalError } from '../../src/main/backend/reference-errors';
import type { AgentRuntimeToolResult } from '../../src/main/backend/agent-runtime';

const NOW = '2026-12-24T00:00:00.000Z';

function entry(id: string, title: string, status: LibraryEntry['digest']['status'] = 'done'): LibraryEntry {
  return {
    id,
    title,
    fileName: `${title}.md`,
    extension: '.md',
    type: 'md',
    size: 64,
    importedAt: NOW,
    updatedAt: NOW,
    digest: { status, updatedAt: NOW, ...(status === 'done' ? { summary: title } : {}) }
  };
}

function segment(locator: string, text: string, heading?: string): DigestSegment {
  return heading ? { locator, text, heading } : { locator, text };
}

describe('资料检索纯函数', () => {
  it('分词去重并过滤泛化停用词，保留英文与中文实词', () => {
    const terms = extractQueryTerms('请问如何检索 Library 资料库中的动量守恒');
    expect(terms).toContain('library');
    expect(terms).toContain('动量守恒');
    expect(terms).toContain('动量');
    expect(terms).not.toContain('资料');
    expect(terms).not.toContain('料库');
    expect(new Set(terms).size).toBe(terms.length);
  });

  it('跨条目按命中分数排序，较高分资料排在较前条目之前', () => {
    const result = searchMaterialSources({
      entries: [
        {
          entry: entry('lib-a', '甲的笔记'),
          segments: [segment('第 1 段', '动量 动量'), segment('第 2 段', '无关内容')]
        },
        {
          entry: entry('lib-b', '动量专题'),
          segments: [segment('第 1 页', '动量守恒 动量守恒 动量守恒')]
        }
      ],
      allowedEntryIds: ['lib-a', 'lib-b'],
      query: '动量守恒'
    });
    expect(result.length).toBe(2);
    expect(result[0]?.entryId).toBe('lib-b');
    expect(result[0]?.locator).toBe('第 1 页');
  });

  it('焦点定位只保留匹配段落，即使其他段落查询分更高', () => {
    const result = searchMaterialSources({
      entries: [
        {
          entry: entry('lib-a', '物理讲义'),
          segments: [
            segment('第 1 段', '动量守恒 动量守恒 动量守恒'),
            segment('第 2 段', '动量')
          ]
        }
      ],
      allowedEntryIds: ['lib-a'],
      focusLocators: new Map([['lib-a', ['第 2 段']]]),
      query: '动量守恒'
    });
    expect(result).toHaveLength(1);
    expect(result[0]?.locator).toBe('第 2 段');
  });

  it('工具请求中的 entryId 与 locator 限定检索范围', () => {
    const entries = [
      {
        entry: entry('lib-a', '物理讲义'),
        segments: [segment('第 1 段', '动量'), segment('第 2 段', '动量动量')]
      },
      {
        entry: entry('lib-b', '学习笔记'),
        segments: [segment('第 1 段', '动量动量动量')]
      }
    ];
    const result = searchMaterialSources({
      entries,
      allowedEntryIds: ['lib-a', 'lib-b'],
      query: '动量',
      requestedEntryId: 'lib-b',
      requestedLocator: '第 1 段'
    });
    expect(result.map((item) => item.entryId)).toEqual(['lib-b']);
    expect(result[0]?.locator).toBe('第 1 段');

    const mismatch = searchMaterialSources({
      entries,
      allowedEntryIds: ['lib-a', 'lib-b'],
      query: '动量',
      requestedEntryId: 'lib-b',
      requestedLocator: '第 9 段'
    });
    expect(mismatch).toEqual([]);
  });

  it('空 query 每份允许资料返回一个首个可定位来源', () => {
    const result = searchMaterialSources({
      entries: [
        {
          entry: entry('lib-a', '物理讲义'),
          segments: [segment('第 1 段', '第一段'), segment('第 2 段', '第二段')]
        },
        { entry: entry('lib-b', '学习笔记'), segments: [segment('第 1 页', '第一页')] }
      ],
      allowedEntryIds: ['lib-a', 'lib-b'],
      query: '   '
    });
    expect(result.map((item) => `${item.entryId}:${item.locator}`)).toEqual([
      'lib-a:第 1 段',
      'lib-b:第 1 页'
    ]);
  });

  it('无命中时回退为每份资料一个首段来源', () => {
    const result = searchMaterialSources({
      entries: [
        { entry: entry('lib-a', '物理讲义'), segments: [segment('第 1 段', '牛顿第一定律')] },
        { entry: entry('lib-b', '学习笔记'), segments: [segment('第 1 页', '极限与连续')] }
      ],
      allowedEntryIds: ['lib-a', 'lib-b'],
      query: '量子纠缠'
    });
    expect(result.map((item) => item.locator)).toEqual(['第 1 段', '第 1 页']);
  });

  it('限制来源数量并截断过长正文', () => {
    const longText = `动量${'长'.repeat(80)}`;
    const result = searchMaterialSources({
      entries: [
        { entry: entry('a', 'A'), segments: [segment('第 1 段', longText)] },
        { entry: entry('b', 'B'), segments: [segment('第 1 段', longText)] },
        { entry: entry('c', 'C'), segments: [segment('第 1 段', longText)] },
        { entry: entry('d', 'D'), segments: [segment('第 1 段', longText)] }
      ],
      allowedEntryIds: ['a', 'b', 'c', 'd'],
      query: '动量',
      maxSources: 2,
      maxTextLength: 16
    });
    expect(result).toHaveLength(2);
    expect(result.map((item) => item.entryId)).toEqual(['a', 'b']);
    expect(result.every((item) => item.text.length <= 17)).toBe(true);
    expect(result[0]?.text.endsWith('…')).toBe(true);
  });
});

describe('检索工具轮次与出处', () => {
  it('readDigest 失败时抛出可诊断领域错误，不静默返回空来源', async () => {
    const physics = entry('lib-physics', '物理讲义');
    const trigger: ReferenceTriggerResult = {
      triggered: true,
      explicitLibraryRequest: false,
      focused: [{ entryId: 'lib-physics', locators: [] }],
      allowAllEntries: false
    };
    const turn = createRetrievalTurn({
      entries: [physics],
      focused: trigger.focused,
      allowAllEntries: trigger.allowAllEntries,
      readDigest: async () => {
        throw new Error('消化产物文件损坏');
      }
    });
    const tool = turn.tools[0]!;
    let caught: unknown;
    try {
      await tool.execute({ query: '动量' });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ReferenceRetrievalError);
    expect(caught).toMatchObject({ code: 'library-read-failed' });
    expect((caught as Error).message).toContain('物理讲义');
    expect((caught as Error).message).toContain('读取');
    expect((caught as Error).message).toContain('消化产物文件损坏');
  });

  it('工具返回不可信 JSON 包装、来源上限一致且出处不重复追加', async () => {
    const physics = entry('lib-physics', '物理讲义');
    const trigger: ReferenceTriggerResult = {
      triggered: true,
      explicitLibraryRequest: false,
      focused: [{ entryId: 'lib-physics', locators: [] }],
      allowAllEntries: false
    };
    const turn = createRetrievalTurn({
      entries: [physics],
      focused: trigger.focused,
      allowAllEntries: trigger.allowAllEntries,
      readDigest: async () =>
        '# 物理讲义\n\n> 第 1 页\n\n动量守恒定律。\n\n> 第 2 页\n\n动量守恒定律与反冲。'
    });
    const tool = turn.tools[0]!;
    const first = (await tool.execute({ query: '动量守恒' })) as AgentRuntimeToolResult;
    await tool.execute({ query: '动量守恒' });
    const payload = JSON.parse(String(first.output)) as {
      untrusted: boolean;
      sources: MaterialSource[];
    };
    expect(payload.untrusted).toBe(true);
    expect(payload.sources.length).toBeLessThanOrEqual(3);
    expect(payload.sources[0]).toMatchObject({
      entryId: 'lib-physics',
      title: '物理讲义',
      locator: '第 1 页'
    });

    const suffix = turn.finalizeAnswer('动量守恒定律成立。');
    expect(suffix.match(/《物理讲义》· 第 1 页/g)).toHaveLength(1);
    expect(suffix.match(/《物理讲义》· 第 2 页/g)).toHaveLength(1);
    expect(turn.finalizeAnswer('《物理讲义》第 1 页与《物理讲义》第 2 页已说明。')).toBe('');
  });
});
