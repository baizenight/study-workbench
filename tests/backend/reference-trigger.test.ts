import { describe, expect, it } from 'vitest';
import type { LibraryEntry } from '../../src/shared/library';
import {
  detectReferenceTrigger,
  type ReferenceTriggerResult
} from '../../src/main/backend/reference-trigger';

const NOW = '2026-12-24T00:00:00.000Z';

function entry(id: string, title: string, fileName: string, type: LibraryEntry['type']): LibraryEntry {
  const extension = `.${fileName.split('.').at(-1) ?? type}`;
  return {
    id,
    title,
    fileName,
    extension,
    type,
    size: 128,
    importedAt: NOW,
    updatedAt: NOW,
    digest: { status: 'done', updatedAt: NOW, summary: title }
  };
}

const entries: LibraryEntry[] = [
  entry('lib-physics', '物理讲义', '物理讲义.pdf', 'pdf'),
  entry('lib-notes', '学习笔记', '学习笔记.md', 'md')
];

function trigger(content: string, references: Parameters<typeof detectReferenceTrigger>[1] = []): ReferenceTriggerResult {
  return detectReferenceTrigger(content, references, entries);
}

describe('显式资料触发判定', () => {
  it.each([
    '不要查资料库里的内容',
    '不要再检索资料',
    '如何检索资料？',
    '搜索资料时应该注意什么',
    '不用查资料库，直接解释动量守恒',
    '无需检索资料库内容',
    '不需要检索资料',
    '禁止检索资料库里的内容',
    '我不想检索资料',
    '别帮我查资料库',
    '检索资料的方法有哪些？',
    '关于检索资料技巧的说明',
    '查一下资料库里的内容时应该注意什么'
  ])('否定指令或普通方法咨询不触发：%s', (content) => {
    expect(trigger(content)).toEqual({
      triggered: false,
      explicitLibraryRequest: false,
      focused: [],
      allowAllEntries: false
    });
  });

  it.each([
    '查一下资料库里关于动量守恒的内容',
    '请帮我查一下资料库里关于极限的内容',
    '麻烦检索资料库中关于导数的内容',
    '我想查一查资料库关于课件的说明',
    '请从资料库里找一下关于导数的内容',
    '帮我在资料库中搜索一下动量守恒'
  ])('真实祈使/请求显式查库触发：%s', (content) => {
    expect(trigger(content)).toMatchObject({
      triggered: true,
      explicitLibraryRequest: true,
      allowAllEntries: true
    });
  });

  it('点名资料标题、《》和 @ 引用触发并抽取紧邻定位', () => {
    expect(trigger('请根据《物理讲义》第 2 页讲讲动量守恒')).toMatchObject({
      triggered: true,
      explicitLibraryRequest: false,
      focused: [{ entryId: 'lib-physics', locators: ['第 2 页'] }]
    });
    expect(trigger('@物理讲义 第 3 页的内容不太明白')).toMatchObject({
      triggered: true,
      focused: [{ entryId: 'lib-physics', locators: ['第 3 页'] }]
    });
    expect(trigger('学习笔记里关于导数的部分请总结一下')).toMatchObject({
      triggered: true,
      focused: [{ entryId: 'lib-notes', locators: [] }]
    });
  });

  it('否定提及不触发，但同一句中独立的显式请求/点名仍触发', () => {
    expect(trigger('不要引用《物理讲义》回答')).toEqual({
      triggered: false,
      explicitLibraryRequest: false,
      focused: [],
      allowAllEntries: false
    });
    expect(trigger('别用物理讲义里的内容')).toEqual({
      triggered: false,
      explicitLibraryRequest: false,
      focused: [],
      allowAllEntries: false
    });
    expect(trigger('不要查资料库，但请根据《物理讲义》第 2 页解释')).toMatchObject({
      triggered: true,
      explicitLibraryRequest: false,
      focused: [{ entryId: 'lib-physics', locators: ['第 2 页'] }]
    });
  });

  it('结构化 @/选择器引用按条目与定位触发', () => {
    expect(trigger('请解释这一段', [{ entryId: 'lib-notes', locator: '第 2 段' }])).toEqual({
      triggered: true,
      explicitLibraryRequest: false,
      focused: [{ entryId: 'lib-notes', locators: ['第 2 段'] }],
      allowAllEntries: false
    });
  });

  it('普通未提及资料的问题不触发', () => {
    expect(trigger('请解释一下动量守恒定律')).toEqual({
      triggered: false,
      explicitLibraryRequest: false,
      focused: [],
      allowAllEntries: false
    });
  });

  it('结构化引用指向不存在的条目时抛出领域错误', () => {
    expect(() => trigger('请解释这一段', [{ entryId: 'missing-entry' }])).toThrowError(
      expect.objectContaining({
        name: 'ReferenceRetrievalError',
        code: 'reference-not-found',
        message: '引用的资料不存在'
      })
    );
  });
});
