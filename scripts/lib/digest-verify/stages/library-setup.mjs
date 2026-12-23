// 工作区准备、夹具导入、等待消化完成与消化状态断言。
import { assert, sleep } from '../../electron-harness.mjs';
import { WORKSPACE_NAME } from '../config.mjs';
import { callWorkbench, importFixturesViaIpc } from '../ipc.mjs';

export async function prepareWorkspace(ctx) {
  const { client, options, runner } = ctx;
  ctx.setStage('workspace');
  let scope = null;
  await runner.check(`在隔离数据目录创建并选中备考工作区「${WORKSPACE_NAME}」`, async () => {
    const snapshotOutcome = await callWorkbench(client, 'getSnapshot', undefined, options.timeoutMs);
    if (!snapshotOutcome.ok) throw new Error(`getSnapshot 失败：${snapshotOutcome.error}`);
    let snapshot = snapshotOutcome.value;
    if (snapshot.settings?.activeMode !== 'exam') {
      const modeOutcome = await callWorkbench(client, 'setActiveMode', { mode: 'exam' }, options.timeoutMs);
      if (!modeOutcome.ok) throw new Error(`setActiveMode 失败：${modeOutcome.error}`);
      snapshot = modeOutcome.value;
    }
    let workspace = snapshot.workspaces.find((item) => item.mode === 'exam' && item.name === WORKSPACE_NAME);
    if (!workspace) {
      const created = await callWorkbench(
        client,
        'createWorkspace',
        { mode: 'exam', name: WORKSPACE_NAME },
        options.timeoutMs
      );
      if (!created.ok) throw new Error(`createWorkspace 失败：${created.error}`);
      snapshot = created.value;
      workspace = snapshot.workspaces.find((item) => item.mode === 'exam' && item.name === WORKSPACE_NAME);
    }
    if (!workspace) throw new Error('创建或查找验证工作区失败');
    if (snapshot.settings?.selectedWorkspaceByMode?.exam !== workspace.id) {
      const selected = await callWorkbench(
        client,
        'selectWorkspace',
        { mode: 'exam', id: workspace.id },
        options.timeoutMs
      );
      if (!selected.ok) throw new Error(`selectWorkspace 失败：${selected.error}`);
      snapshot = selected.value;
    }
    assert(snapshot.settings?.selectedWorkspaceByMode?.exam === workspace.id, '工作区未被选中');
    scope = { mode: 'exam', workspaceId: workspace.id };
    return { workspaceId: workspace.id, workspaceName: workspace.name };
  });
  if (!scope) throw new Error('前置失败：未能准备隔离工作区');
  ctx.scope = scope;
}

export async function importFixtures(ctx) {
  const { client, options, runner, scope, fixtures } = ctx;
  ctx.setStage('import');
  await runner.check(`导入夹具（${fixtures.map((fixture) => fixture.file).join('、')}）`, async () => {
    const outcome = await importFixturesViaIpc(client, { ...scope, fixtures }, options.timeoutMs);
    if (!outcome.ok) throw new Error(`importLibraryFiles 失败：${outcome.error}`);
    const result = outcome.value;
    assert(Array.isArray(result?.importedIds), 'importLibraryFiles 未返回 importedIds');
    assert(
      result.importedIds.length === fixtures.length,
      `导入数量不符：期望 ${fixtures.length}，实际 ${result.importedIds.length}（skipped：${JSON.stringify(result.skipped ?? [])}）`
    );
    assert((result.skipped ?? []).length === 0, `存在被跳过的夹具：${JSON.stringify(result.skipped)}`);
    ctx.imports = result;
    return { importedIds: result.importedIds.length };
  });
  if (!ctx.imports) throw new Error('前置失败：夹具导入未成功');
}

export async function waitForDigests(ctx) {
  const { client, options, runner, fixtures, scope } = ctx;
  ctx.setStage('digest-wait');
  let records = [];
  await runner.check(`等待全部资料消化结束（超时 ${options.digestTimeoutMs}ms）`, async () => {
    const deadline = Date.now() + options.digestTimeoutMs;
    let latest = null;
    for (;;) {
      const outcome = await callWorkbench(client, 'getLibrary', scope, options.timeoutMs);
      if (!outcome.ok) throw new Error(`getLibrary 失败：${outcome.error}`);
      latest = outcome.value;
      const pending = (latest.entries ?? []).filter((entry) => entry.digest?.status === 'digesting');
      if (pending.length === 0) break;
      if (Date.now() >= deadline) {
        throw new Error(
          `等待消化完成超时（${options.digestTimeoutMs}ms），仍在消化：${pending.map((entry) => entry.title).join('、')}`
        );
      }
      await sleep(250);
    }
    records = fixtures.map((fixture) => {
      const entry = latest.entries.find((item) => item.fileName === fixture.file);
      assert(entry, `消化结束后资料库中找不到 ${fixture.file}`);
      return { fixture, entry, markdown: null };
    });
    return {
      entries: records.map((record) => ({
        file: record.fixture.file,
        status: record.entry.digest?.status
      }))
    };
  });
  if (records.length === 0) throw new Error('前置失败：未取得消化条目');
  ctx.records = records;
}

export async function verifyDigestStates(ctx) {
  ctx.setStage('digest-state');
  await ctx.runner.check(
    '消化状态：TXT/MD/PDF/PPTX/恶意 MD 已完成且含摘要关键词；扫描件 PDF 失败且原因可读',
    async () => {
      const problems = [];
      for (const record of ctx.records) {
        const { fixture, entry } = record;
        if (fixture.expect === 'done') {
          if (entry.digest?.status !== 'done') {
            problems.push(`${fixture.file}: 期望 done，实际 ${entry.digest?.status}（${entry.digest?.error ?? '无错误信息'}）`);
            continue;
          }
          if (!entry.digest.summary || typeof entry.digest.summary !== 'string') {
            problems.push(`${fixture.file}: 缺少简短说明 summary`);
          }
          if (!Array.isArray(entry.digest.keywords) || entry.digest.keywords.length === 0) {
            problems.push(`${fixture.file}: 缺少关键词 keywords`);
          }
        } else if (entry.digest?.status !== 'failed') {
          problems.push(`${fixture.file}: 期望 failed，实际 ${entry.digest?.status}`);
          continue;
        } else {
          const reason = String(entry.digest.error ?? '');
          if (reason.trim().length === 0) problems.push(`${fixture.file}: 失败原因为空`);
          if (!/文字层/.test(reason) || !/OCR/i.test(reason)) {
            problems.push(`${fixture.file}: 失败原因未明确指向文字层/OCR：${reason || '（空）'}`);
          }
        }
      }
      assert(problems.length === 0, problems.join('；'));
      return true;
    }
  );
}
