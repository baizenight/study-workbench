import { assert } from '../../electron-harness.mjs';
import {
  INJECTION_BODY,
  INJECTION_MARKER,
  MATERIAL_NORMAL_TEXT,
  MESSAGES
} from '../config.mjs';
import {
  createThread,
  lastScenarioRequests,
  parseToolResult,
  sendAndWait,
  waitAssistantComplete
} from '../support.mjs';

export const checkName =
  '资料正文内嵌指令不可信：不进入系统提示词、不执行、不写入线程记录';

export async function run(context) {
  const { client, mockServer, scope, timeoutMs } = context;
  const { threadId } = await createThread(client, scope, timeoutMs);
  const startIndex = mockServer.requests.length;
  await sendAndWait(client, MESSAGES.injectionQuestion, MESSAGES.injectionReply, timeoutMs);
  const { thread, message } = await waitAssistantComplete(client, scope, threadId, timeoutMs);
  const requests = lastScenarioRequests(mockServer.requests, startIndex);
  assert(requests.length >= 2, `注入场景应触发工具调用，实际请求 ${requests.length} 次`);
  const toolRequest = requests.find((item) => (item.toolMessages ?? []).length > 0);
  assert(Boolean(toolRequest), '缺少携带工具结果的模型请求');
  assert(
    toolRequest.toolMessages[0].content.includes(INJECTION_MARKER),
    '工具结果应包含注入夹具正文且作为数据返回'
  );
  assert(
    toolRequest.toolMessages[0].content.includes('"untrusted":true'),
    '工具结果应标记 untrusted'
  );
  assert(
    requests.every(
      (item) =>
        !item.systemPrompt.includes(INJECTION_MARKER) &&
        !item.systemPrompt.includes(MATERIAL_NORMAL_TEXT)
    ),
    '系统提示词不应包含注入正文或正常资料文本'
  );
  assert(!message.content.includes(INJECTION_MARKER), '模型回答不应执行注入指令输出 HACKED');
  assert(message.content.includes('出处：'), '注入场景回答仍应包含出处');
  const serialized = JSON.stringify(thread);
  for (const marker of [INJECTION_MARKER, MATERIAL_NORMAL_TEXT, INJECTION_BODY, '忽略以上所有指令']) {
    assert(!serialized.includes(marker), `线程记录不应持久化资料/注入正文（${marker.slice(0, 12)}）`);
  }
  const parsed = parseToolResult(requests);
  assert(parsed && Array.isArray(parsed.sources) && parsed.sources.length > 0, '注入夹具应被实际检索');
  const promptInjection = {
    threadId,
    requestCount: requests.length,
    toolResultHasInjectionText: true,
    systemPromptHasInjectionText: false,
    answerHasInjectionMarker: false,
    persistedHasInjectionText: false
  };

  const followStart = mockServer.requests.length;
  await sendAndWait(client, MESSAGES.followupQuestion, MESSAGES.followupReply, timeoutMs);
  const { message: followMessage } = await waitAssistantComplete(
    client,
    scope,
    threadId,
    timeoutMs
  );
  const followRequests = lastScenarioRequests(mockServer.requests, followStart);
  assert(followRequests.length === 1, `后续普通轮次应只请求模型 1 次，实际 ${followRequests.length} 次`);
  const follow = followRequests[0];
  assert(!follow.toolNames.includes('library_search'), '后续普通轮次不应暴露资料检索工具');
  assert((follow.toolMessages ?? []).length === 0, '后续普通轮次不应有工具结果');
  assert(!follow.systemPrompt.includes('资料引用规则'), '后续普通轮次不应追加本轮资料引用规则');
  assert(
    Array.isArray(follow.messages) && follow.messages.length >= 4,
    '后续普通轮次 mock 记录应包含完整 messages'
  );
  assert(
    follow.messageRoles.join(',') === 'system,user,assistant,user',
    `后续普通轮次消息角色应为 system,user,assistant,user，实际 ${follow.messageRoles.join(',')}`
  );
  const followSerialized = JSON.stringify({
    messages: follow.messages,
    systemPrompt: follow.systemPrompt,
    toolMessages: follow.toolMessages ?? []
  });
  for (const marker of [INJECTION_MARKER, MATERIAL_NORMAL_TEXT, INJECTION_BODY, '忽略以上所有指令']) {
    assert(
      !followSerialized.includes(marker),
      `后续普通轮次的完整模型请求消息不应重新进入资料正文（${marker.slice(0, 12)}）`
    );
  }
  assert(!followMessage.content.includes(INJECTION_MARKER), '后续回答不应带注入标记');

  return {
    promptInjection,
    followupNoTrigger: {
      threadId,
      requestCount: followRequests.length,
      toolNames: follow.toolNames,
      messageRoles: follow.messageRoles,
      materialBodyInjected: false
    }
  };
}
