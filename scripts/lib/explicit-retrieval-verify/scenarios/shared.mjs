import { assert } from '../../electron-harness.mjs';

/**
 * 断言被引用的资料正文没有进入持久化的线程消息或快照。
 * sources 来自 mock 服务实际收到的 tool 结果（untrusted JSON）。
 */
export function assertSourceBodiesNotPersisted({ thread, snapshot, sources, label }) {
  assert(Array.isArray(sources) && sources.length > 0, `${label}：工具结果缺少 sources`);
  const serializedThread = JSON.stringify(thread);
  const serializedSnapshot = JSON.stringify(snapshot);
  for (const source of sources) {
    const text = typeof source.text === 'string' ? source.text : '';
    if (text.length === 0) continue;
    const encodedFull = JSON.stringify(text).slice(1, -1);
    assert(
      !serializedThread.includes(encodedFull),
      `${label}：被引用资料正文不应写入对话线程消息`
    );
    assert(
      !serializedSnapshot.includes(encodedFull),
      `${label}：被引用资料正文不应写入对话快照`
    );
    const encodedPrefix = JSON.stringify(text.slice(0, 60)).slice(1, -1);
    assert(
      !serializedThread.includes(encodedPrefix),
      `${label}：被引用资料正文片段不应写入对话线程消息`
    );
    assert(
      !serializedSnapshot.includes(encodedPrefix),
      `${label}：被引用资料正文片段不应写入对话快照`
    );
  }
}
