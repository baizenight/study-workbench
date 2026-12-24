import { assert } from '../../electron-harness.mjs';
import { MESSAGES } from '../config.mjs';
import {
  createThread,
  lastScenarioRequests,
  parseToolResult,
  sendAndWait,
  waitAssistantComplete
} from '../support.mjs';

export const checkName = '明确要求「查一下资料库里……」触发检索并附出处';

export const EXPECTED_LIBRARY_SOURCES = Object.freeze([
  { title: '物理课件', locator: '第 2 页幻灯片' },
  { title: '物理课件', locator: '第 3 页幻灯片' },
  { title: '课堂笔记', locator: '第 2 段' }
]);

export function assertExpectedLibrarySources(sources) {
  assert(Array.isArray(sources), '工具结果 sources 应为数组');
  assert(
    sources.length === EXPECTED_LIBRARY_SOURCES.length,
    `显式查库来源数量应为 ${EXPECTED_LIBRARY_SOURCES.length} 条，实际 ${sources.length}`
  );
  EXPECTED_LIBRARY_SOURCES.forEach((expected, index) => {
    const actual = sources[index];
    assert(
      actual?.title === expected.title && actual?.locator === expected.locator,
      `第 ${index + 1} 条来源应为《${expected.title}》· ${expected.locator}，实际为 ${JSON.stringify(actual)}`
    );
  });
}

export async function run(context) {
  const { client, mockServer, scope, timeoutMs } = context;
  const { threadId } = await createThread(client, scope, timeoutMs);
  const startIndex = mockServer.requests.length;
  await sendAndWait(client, MESSAGES.libraryQuestion, MESSAGES.libraryReply, timeoutMs);
  const { message } = await waitAssistantComplete(client, scope, threadId, timeoutMs);
  assert(
    message.content.includes('出处：') && /《[^》]+》·.+/.test(message.content),
    '显式查资料库的回答应包含资料名与定位出处'
  );

  const requests = lastScenarioRequests(mockServer.requests, startIndex);
  assert(requests.length >= 2, `显式查资料库应触发工具调用，实际请求 ${requests.length} 次`);
  const toolRequest = requests.find((item) => (item.toolMessages ?? []).length > 0);
  assert(Boolean(toolRequest), '缺少携带工具结果的模型请求');
  assert(
    toolRequest.toolMessages[0].content.includes('"untrusted":true'),
    '工具结果应包装为不可信数据'
  );
  const parsed = parseToolResult(requests);
  assert(parsed && parsed.untrusted === true, '工具结果应包含 untrusted 标记');
  assertExpectedLibrarySources(parsed.sources);
  return {
    threadId,
    requestCount: requests.length,
    sourceCount: parsed.sources.length,
    sources: parsed.sources.map((source) => ({ title: source.title, locator: source.locator })),
    assistantContent: message.content
  };
}
