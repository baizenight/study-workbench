import { assert, sleep } from '../../electron-harness.mjs';
import { selectPresetExpression } from '../probes.mjs';
import { MESSAGES } from '../config.mjs';
import {
  createThread,
  ev,
  getChat,
  lastScenarioRequests,
  pollEval,
  sendAndWait,
  waitAssistantComplete
} from '../support.mjs';

export const checkName = '预设关闭「资料检索」工具权限时检索工具不可用';

export async function run(context) {
  const { client, mockServer, scope, timeoutMs, presetId } = context;
  assert(typeof presetId === 'string' && presetId.length > 0, '缺少禁用检索预设');
  const { threadId } = await createThread(client, scope, timeoutMs);
  const presetDeadline = Date.now() + timeoutMs;
  for (;;) {
    const optionState = await ev(
      client,
      `(() => {
        const select = document.querySelector('select[aria-label="预设选择"]');
        if (!select) return { hasOption: false, values: [] };
        const values = [...select.options].map((option) => option.value);
        return { hasOption: values.includes(${JSON.stringify(presetId)}), values };
      })()`,
      timeoutMs
    );
    if (optionState?.hasOption === true) break;
    if (Date.now() >= presetDeadline) {
      const presetSnapshot = await ev(
        client,
        'window.workbench.getPresetSnapshot()',
        timeoutMs,
        true
      );
      const snapIds = (presetSnapshot?.presets ?? []).map((preset) => preset.id);
      throw new Error(
        `等待超时：预设选项加载（期望 ${presetId}；实际选项 ${JSON.stringify(optionState?.values ?? [])}；快照 ${JSON.stringify(snapIds)}）`
      );
    }
    await sleep(120);
  }
  await pollEval(client, selectPresetExpression(presetId), timeoutMs, '切换禁用资料检索预设');
  const deadline = Date.now() + timeoutMs;
  let presetSwitched = false;
  while (Date.now() < deadline) {
    const snapshot = await getChat(client, scope, timeoutMs);
    if (snapshot.threads.find((thread) => thread.id === threadId)?.presetId === presetId) {
      presetSwitched = true;
      break;
    }
    await sleep(120);
  }
  assert(presetSwitched, '等待禁用检索预设生效超时');

  const startIndex = mockServer.requests.length;
  await sendAndWait(client, MESSAGES.disabledQuestion, MESSAGES.disabledReply, timeoutMs);
  const { message } = await waitAssistantComplete(client, scope, threadId, timeoutMs);
  const requests = lastScenarioRequests(mockServer.requests, startIndex);
  assert(requests.length === 1, `禁用检索预设应只请求模型 1 次，实际 ${requests.length} 次`);
  const request = requests[0];
  assert(!request.toolNames.includes('library_search'), '禁用检索预设不应暴露 library_search');
  assert((request.toolMessages ?? []).length === 0, '禁用检索预设不应产生工具结果');
  assert(!request.systemPrompt.includes('资料检索'), '禁用检索预设提示词不应包含资料检索工具');
  assert(!request.systemPrompt.includes('资料引用规则'), '禁用检索预设不应追加本轮引用规则');
  assert(!message.content.includes('资料检索'), '禁用检索预设回答不应出现资料检索');
  assert(!message.content.includes('出处：'), '禁用检索预设回答不应出现引用出处');
  return {
    threadId,
    presetId,
    requestCount: requests.length,
    toolNames: request.toolNames,
    messageRoles: request.messageRoles,
    assistantContent: message.content
  };
}
