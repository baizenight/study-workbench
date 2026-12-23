import { describe, expect, it, vi } from 'vitest';
import {
  CHAT_BASE_SYSTEM_PROMPT,
  createSystemPromptAssembler,
  type SystemPromptExtensionPoint
} from '../../src/main/backend/system-prompt';

describe('系统提示词拼装', () => {
  it('默认只输出基础提示词，不包含扩展点标题、学习档案或资料库内容', async () => {
    const prompt = await createSystemPromptAssembler()({ threadId: 't1' });
    expect(prompt).toBe(CHAT_BASE_SYSTEM_PROMPT.trim());
    expect(prompt).not.toContain('预设扩展');
    expect(prompt).not.toContain('技能扩展');
    expect(prompt).not.toContain('学习档案');
    expect(prompt).not.toContain('资料库');
    expect(prompt.endsWith('\n')).toBe(false);
  });

  it('空的预设/技能扩展点不留下多余分隔符', async () => {
    const empty: SystemPromptExtensionPoint = { collect: () => [] };
    const assembler = createSystemPromptAssembler({
      basePrompt: '  基础提示  ',
      presets: empty,
      skills: empty
    });
    expect(await assembler({ threadId: 't1' })).toBe('基础提示');
  });

  it('按基础提示词→预设→技能顺序用空行分隔，并过滤空白片段', async () => {
    const presets: SystemPromptExtensionPoint = {
      collect: () => [
        { id: 'p1', content: '  预设一  ' },
        { id: 'p2', content: '   ' },
        { id: 'p3', content: '预设二' }
      ]
    };
    const skills: SystemPromptExtensionPoint = {
      collect: async () => [
        { id: 's1', content: '技能一' },
        { id: 's2', content: '\n技能二\n' }
      ]
    };
    const assembler = createSystemPromptAssembler({
      basePrompt: '基础提示',
      presets,
      skills
    });
    expect(await assembler({ threadId: 'thread-42' })).toBe(
      '基础提示\n\n预设一\n\n预设二\n\n技能一\n\n技能二'
    );
  });

  it('基础提示词为空时拼接扩展内容也不带前导分隔符', async () => {
    const assembler = createSystemPromptAssembler({
      basePrompt: '   ',
      skills: { collect: () => [{ id: 's', content: '技能内容' }] }
    });
    expect(await assembler({ threadId: 't1' })).toBe('技能内容');
  });

  it('把上下文传给两个扩展点并按固定顺序各调用一次', async () => {
    const order: string[] = [];
    const context = { threadId: 'thread-7' };
    const presets: SystemPromptExtensionPoint = {
      collect: vi.fn((ctx) => {
        order.push(`presets:${ctx.threadId}`);
        return [{ id: 'p', content: 'P' }];
      })
    };
    const skills: SystemPromptExtensionPoint = {
      collect: vi.fn(async (ctx) => {
        order.push(`skills:${ctx.threadId}`);
        return [{ id: 's', content: 'S' }];
      })
    };
    const assembler = createSystemPromptAssembler({ basePrompt: 'B', presets, skills });
    expect(await assembler(context)).toBe('B\n\nP\n\nS');
    expect(order).toEqual(['presets:thread-7', 'skills:thread-7']);
    expect(presets.collect).toHaveBeenCalledTimes(1);
    expect(skills.collect).toHaveBeenCalledTimes(1);
  });
});
