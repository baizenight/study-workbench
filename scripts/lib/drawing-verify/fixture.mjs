// Ticket 16 真机验收的固定元信息与确定性绘图夹具。
import { readFile } from 'node:fs/promises';
import path from 'node:path';

export const EVIDENCE_RELATIVE_PATH = 'docs/ui/drawing-evidence.json';
export const DEFAULT_OUT_DIR = 'docs/ui/screenshots';
export const TEMP_PREFIX = 'study-workbench-16-drawing-';
export const TICKET_ID = '16-drawing-and-artifacts';
export const WORKSPACE_HASH = '#/workspace';
export const THREAD_ID = 'thread-drawing-16';
export const FIXTURE_TIME = '2026-12-23T08:00:00.000Z';
export const THEMES = Object.freeze(['dark', 'light']);
export const FIXTURE_FILES = Object.freeze([
  'mermaid.mmd',
  'sample.svg',
  'function.json',
  'geometry.json'
]);

export async function readFixtureSource(root, fileName) {
  return (await readFile(path.join(root, 'tests', 'fixtures', 'drawings', fileName), 'utf8')).trim();
}

export function buildDrawingMessage(fixtures) {
  return [
    '## 对话绘图样例',
    '以下四类图形均在对话内由本地依赖离线渲染。',
    '```mermaid',
    fixtures.mermaid,
    '```',
    '```svg',
    fixtures.svg,
    '```',
    '```function',
    fixtures.functionJson,
    '```',
    '```geometry',
    fixtures.geometryJson,
    '```'
  ].join('\n');
}

export function createFixtureThreadsState(message) {
  return {
    activeThreadId: THREAD_ID,
    threads: [
      {
        id: THREAD_ID,
        title: '四类绘图样例',
        createdAt: FIXTURE_TIME,
        updatedAt: FIXTURE_TIME,
        messages: [
          {
            id: 'msg-user-16',
            role: 'user',
            content: '请展示 Mermaid、SVG、函数图和几何图。',
            status: 'complete',
            createdAt: FIXTURE_TIME
          },
          {
            id: 'msg-assistant-16',
            role: 'assistant',
            content: message,
            status: 'complete',
            createdAt: FIXTURE_TIME
          }
        ]
      }
    ]
  };
}
