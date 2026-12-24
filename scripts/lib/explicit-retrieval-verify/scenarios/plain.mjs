import { assert } from '../../electron-harness.mjs';
import { INJECTION_MARKER, MATERIAL_NORMAL_TEXT, MESSAGES } from '../config.mjs';
import {
  createThread,
  lastScenarioRequests,
  sendAndWait,
  waitAssistantComplete
} from '../support.mjs';

export const checkName = '未提及资料的普通提问不触发检索、不注入资料内容';

export async function run(context) {
  const { client, mockServer, scope, timeoutMs } = context;
  const { threadId } = await createThread(client, scope, timeoutMs);
  const startIndex = mockServer.requests.length;
  await sendAndWait(client, MESSAGES.plain, MESSAGES.plainReply, timeoutMs);
  const { snapshot, message } = await waitAssistantComplete(client, scope, threadId, timeoutMs);
  const requests = lastScenarioRequests(mockServer.requests, startIndex);
  assert(requests.length === 1, `普通提问应只请求模型 1 次，实际 ${requests.length} 次`);
  const request = requests[0];
  assert(!request.toolNames.includes('library_search'), '普通提问不应暴露资料检索工具');
  assert(
    request.messageRoles.length === 2,
    `普通提问消息角色应为 system,user，实际 ${request.messageRoles.join(',')}`
  );
  assert((request.toolMessages ?? []).length === 0, '普通提问不应产生工具结果');
  assert(!request.systemPrompt.includes(MATERIAL_NORMAL_TEXT), '系统提示词不应包含资料正文');
  assert(!request.systemPrompt.includes(INJECTION_MARKER), '系统提示词不应包含注入文本');
  assert(!message.content.includes('出处：'), '普通回答不应出现引用出处');
  assert(
    !JSON.stringify(request.messages).includes(MATERIAL_NORMAL_TEXT) &&
      !JSON.stringify(request.messages).includes(INJECTION_MARKER),
    '普通提问的完整请求消息不应包含资料正文或注入标记'
  );
  assert(snapshot.threads.some((thread) => thread.id === threadId), '对话线程快照缺失');
  return {
    threadId,
    requestCount: requests.length,
    toolNames: request.toolNames,
    messageRoles: request.messageRoles,
    hasMaterialContent: false
  };
}
