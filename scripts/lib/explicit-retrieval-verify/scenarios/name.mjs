import { assert } from '../../electron-harness.mjs';
import {
  INJECTION_BODY,
  MATERIAL_NORMAL_TEXT,
  MESSAGES,
  TITLES
} from '../config.mjs';
import {
  createThread,
  lastScenarioRequests,
  parseToolResult,
  sendAndWait,
  setTheme,
  waitAssistantComplete
} from '../support.mjs';
import { assertSourceBodiesNotPersisted } from './shared.mjs';

export const checkName = '点名资料名与定位触发检索，回答附资料名+页码出处';

export async function run(context) {
  const { client, mockServer, scope, timeoutMs, options, capture } = context;
  const { threadId } = await createThread(client, scope, timeoutMs);
  const startIndex = mockServer.requests.length;
  await sendAndWait(client, MESSAGES.nameQuestion, MESSAGES.nameReply, timeoutMs);
  const { snapshot, thread, message } = await waitAssistantComplete(
    client,
    scope,
    threadId,
    timeoutMs
  );
  assert(
    message.content.includes('出处：') &&
      message.content.includes(`《${TITLES.samplePdf}》`) &&
      message.content.includes('第 2 页'),
    '点名资料与页码的回答应包含《资料名》与页码出处'
  );

  const requests = lastScenarioRequests(mockServer.requests, startIndex);
  assert(requests.length >= 2, `点名资料应触发工具调用，实际模型请求 ${requests.length} 次`);
  assert(
    requests[0].toolNames.includes('library_search'),
    '首次请求应暴露 library_search 工具'
  );
  assert(
    requests[0].systemPrompt.includes('资料引用规则'),
    '系统提示词应追加本轮资料引用规则'
  );
  assert(
    !requests[0].systemPrompt.includes(MATERIAL_NORMAL_TEXT),
    '系统提示词不应包含资料正文'
  );
  const toolRequest = requests.find((item) => (item.toolMessages ?? []).length > 0);
  assert(Boolean(toolRequest), '缺少携带工具结果的模型请求');
  assert(
    toolRequest.toolMessages[0].content.includes('"untrusted":true'),
    '工具结果应包装为不可信数据'
  );
  assert(toolRequest.toolMessages[0].content.includes('第 2 页'), '工具结果应包含第 2 页定位');
  assert(
    !toolRequest.systemPrompt.includes(INJECTION_BODY),
    '系统提示词不应包含注入夹具正文'
  );

  const parsed = parseToolResult(requests);
  assert(
    parsed && parsed.untrusted === true && Array.isArray(parsed.sources) && parsed.sources.length > 0,
    '点名资料的工具结果应返回不可信 sources'
  );
  assertSourceBodiesNotPersisted({
    thread,
    snapshot,
    sources: parsed.sources,
    label: '点名资料'
  });
  const threadJson = JSON.stringify(thread);
  assert(
    !threadJson.includes('Kinetic Energy') && !threadJson.includes('Mass-Energy'),
    '被点名的 PDF 消化产物正文不应持久化到线程'
  );
  assert(
    thread.messages.every((item) => !item.content.includes(MATERIAL_NORMAL_TEXT)),
    '资料正文不应写入对话记录'
  );

  await setTheme(client, 'dark', options);
  await capture('citation', 'dark');
  await setTheme(client, 'light', options);
  await capture('citation', 'light');
  await setTheme(client, 'dark', options);

  assert(snapshot.threads.some((item) => item.id === threadId), '线程快照缺失');
  return {
    threadId,
    requestCount: requests.length,
    toolNames: requests[0].toolNames,
    citation: { title: TITLES.samplePdf, locator: '第 2 页' },
    assistantContent: message.content
  };
}
