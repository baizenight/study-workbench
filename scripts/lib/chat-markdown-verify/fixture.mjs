// Ticket 03b 真机验收的固定元信息与确定性对话夹具。
export const SCRIPT_RELATIVE_PATH = 'scripts/verify-chat-markdown-ui.mjs';
export const COMMAND_TEXT = 'node scripts/verify-chat-markdown-ui.mjs';
export const EVIDENCE_RELATIVE_PATH = 'docs/ui/chat-markdown-evidence.json';
export const TEMP_PREFIX = 'study-workbench-03b-chat-';
export const THEMES = Object.freeze(['dark', 'light']);

export const FIXTURE_THREAD_ID = 'thread-newton-2';
export const FIXTURE_THREAD_TITLE = '牛顿第二定律：公式与排版';
export const FIXTURE_USER_CONTENT = '请按 Markdown 和公式讲解牛顿第二定律';
export const FIXTURE_TIME = '2026-12-23T08:00:00.000Z';
export const FIXTURE_ASSISTANT_TIME = '2026-12-23T08:00:01.000Z';
export const FIXTURE_NAME = '牛顿第二定律 Markdown + KaTeX 真机排版夹具';

// 实际内容必须包含 $F = ma$、$$\na = \frac{F}{m}\n$$ 与 fenced ts 代码块。
export const FIXTURE = [
  '## 牛顿第二定律',
  '',
  '物体加速度与合外力成正比，公式为 $F = ma$。',
  '',
  '$$',
  'a = \\frac{F}{m}',
  '$$',
  '',
  '- 合外力与加速度方向相同',
  '- 质量是惯性大小的量度',
  '',
  '1. 确定研究对象',
  '2. 列出受力方程',
  '',
  '| 物理量 | 符号 | 单位 |',
  '| --- | --- | --- |',
  '| 力 | F | N |',
  '',
  '```ts',
  'const force = (m: number, a: number) => m * a;',
  '```',
  '',
  '> 公式适用于惯性参考系。'
].join('\n');

export function createFixtureThreadsState() {
  return {
    threads: [
      {
        id: FIXTURE_THREAD_ID,
        title: FIXTURE_THREAD_TITLE,
        createdAt: FIXTURE_TIME,
        updatedAt: FIXTURE_TIME,
        messages: [
          {
            id: 'msg-user-1',
            role: 'user',
            content: FIXTURE_USER_CONTENT,
            status: 'complete',
            createdAt: FIXTURE_TIME
          },
          {
            id: 'msg-assistant-1',
            role: 'assistant',
            content: FIXTURE,
            status: 'complete',
            createdAt: FIXTURE_ASSISTANT_TIME
          }
        ]
      }
    ],
    activeThreadId: FIXTURE_THREAD_ID
  };
}
