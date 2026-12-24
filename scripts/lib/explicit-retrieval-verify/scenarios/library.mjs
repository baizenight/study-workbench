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
  assert(Array.isArray(parsed.sources) && parsed.sources.length > 0, '工具结果应包含 sources');
  assert(
    parsed.sources.some(
      (source) => typeof source?.title === 'string' && typeof source?.locator === 'string' && source.locator.length > 0
    ),
    '工具结果 source 应包含资料名与定位信息'
  );
  return {
    threadId,
    requestCount: requests.length,
    sourceCount: parsed.sources.length,
    sources: parsed.sources.map((source) => ({ title: source.title, locator: source.locator })),
    assistantContent: message.content
  };
}
