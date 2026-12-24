import { assert } from '../../electron-harness.mjs';
import {
  CLOSE_DIALOG_EXPRESSION,
  DIALOG_READY_EXPRESSION,
  OPEN_DIALOG_EXPRESSION,
  chipPresentExpression,
  chooseEntryExpression,
  chooseSegmentExpression,
  segmentButtonExistsExpression
} from '../probes.mjs';
import { MATERIAL_NORMAL_TEXT, MESSAGES, TITLES } from '../config.mjs';
import { pollEval, setTheme } from '../support.mjs';
import {
  createThread,
  lastScenarioRequests,
  parseToolResult,
  sendAndWait,
  waitAssistantComplete
} from '../support.mjs';
import { assertSourceBodiesNotPersisted } from './shared.mjs';

export const checkName = '@/选择器引用资料段落可加载资料库并随轮次发送';

export async function run(context) {
  const { client, mockServer, scope, timeoutMs, options, capture, fixtures } = context;
  const { threadId } = await createThread(client, scope, timeoutMs);
  await pollEval(client, OPEN_DIALOG_EXPRESSION, timeoutMs, '打开引用资料选择器');
  await pollEval(client, DIALOG_READY_EXPRESSION, timeoutMs, '资料引用对话框');
  await pollEval(client, chooseEntryExpression(TITLES.samplePdf), timeoutMs, '选择物理试卷');
  await pollEval(
    client,
    segmentButtonExistsExpression(TITLES.samplePdf, '第 1 页'),
    timeoutMs,
    '加载物理试卷第 1 页段落'
  );
  await setTheme(client, 'dark', options);
  await capture('selector', 'dark');
  await setTheme(client, 'light', options);
  await capture('selector', 'light');
  await setTheme(client, 'dark', options);

  await pollEval(
    client,
    chooseSegmentExpression(TITLES.samplePdf, '第 1 页'),
    timeoutMs,
    '选择第 1 页段落'
  );
  await pollEval(
    client,
    chipPresentExpression(`《${TITLES.samplePdf}》· 第 1 页`),
    timeoutMs,
    '生成引用标签'
  );
  await pollEval(client, CLOSE_DIALOG_EXPRESSION, timeoutMs, '关闭选择器');

  const startIndex = mockServer.requests.length;
  await sendAndWait(client, MESSAGES.selectorQuestion, MESSAGES.selectorReply, timeoutMs);
  const { snapshot, thread, message } = await waitAssistantComplete(
    client,
    scope,
    threadId,
    timeoutMs
  );
  assert(
    message.content.includes('出处：') &&
      message.content.includes(`《${TITLES.samplePdf}》`) &&
      message.content.includes('第 1 页'),
    '选择器引用段落应触发回答附资料名+定位出处'
  );

  const fixture = fixtures.find((item) => item.title === TITLES.samplePdf);
  assert(Boolean(fixture), '缺少物理试卷夹具元数据');
  const userMessage = [...thread.messages].reverse().find((item) => item.role === 'user');
  assert(
    userMessage && Array.isArray(userMessage.references) && userMessage.references.length > 0,
    '用户消息应持久化引用元数据'
  );
  const reference = userMessage.references[0];
  assert(
    reference.entryId === fixture.entryId && reference.locator === '第 1 页',
    '用户消息引用元数据应指向所选资料与第 1 页'
  );

  const requests = lastScenarioRequests(mockServer.requests, startIndex);
  assert(requests.length >= 2, '@ 选择器引用应触发工具调用');
  const toolRequest = requests.find((item) => (item.toolMessages ?? []).length > 0);
  assert(Boolean(toolRequest), '缺少携带工具结果的模型请求');
  assert(toolRequest.toolMessages[0].content.includes('第 1 页'), '工具结果应包含所选定位');
  const parsed = parseToolResult(requests);
  assert(
    parsed && parsed.untrusted === true && Array.isArray(parsed.sources) && parsed.sources.length > 0,
    '选择器引用应返回不可信 sources'
  );
  assertSourceBodiesNotPersisted({
    thread,
    snapshot,
    sources: parsed.sources,
    label: '选择器引用'
  });
  assert(
    !JSON.stringify(thread).includes(MATERIAL_NORMAL_TEXT) &&
      !JSON.stringify(snapshot).includes(MATERIAL_NORMAL_TEXT),
    '资料正文不应写入线程或快照'
  );
  return {
    threadId,
    requestCount: requests.length,
    reference,
    assistantContent: message.content
  };
}
