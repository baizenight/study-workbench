#!/usr/bin/env node
// Ticket 18 真机 Electron 验证：应用内 Markdown 编辑器（新建/编辑/保存/重启持久化/实时预览与公式/右侧栏联动/未保存保护/越界拒绝/明暗主题）。
// 用法：node scripts/verify-markdown-editor.mjs [--skip-build] [--keep-data] [--json]
//   [--out-dir docs/ui/screenshots] [--width 1512] [--height 982] [--timeout 60000]

import { access, mkdir, mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  assert,
  captureScreenshot,
  createCheckRunner,
  errorMessage,
  isMainModule,
  killProcessTree,
  resolveRootFromMetaUrl,
  runBuild,
  sleep,
  verifyBuildOutputs,
  waitForChildExit
} from './lib/electron-harness.mjs';
import {
  applyViewport,
  cleanupRuntime,
  connectPageSession,
  createAliveChecker,
  createLogger,
  createState,
  spawnElectronInstance,
  waitForPageReady
} from './lib/digest-verify/runtime.mjs';
import { navigateToWorkspace, reloadPage } from './lib/chat-markdown-verify/browser.mjs';
import {
  callRejected,
  clickEditorSave,
  clickFile,
  clickSelector,
  clickUnsavedDialogButton,
  clickWorkspace,
  createMonitor,
  evalPage,
  fileButtonExists,
  fillCreateDialogAndSubmit,
  getEditorState,
  getUnsavedDialog,
  insertIntoEditor,
  openCreateDialog,
  openFileEditor,
  parseArgs,
  previewTextContains,
  setInputValue,
  waitCycle,
  waitForEditorClosed,
  waitForEditorOpen,
  waitForEditorPreview,
  waitForEditorReady,
  waitForSavedStatus,
  waitForSelector,
  waitForUnsavedDialog,
  writePassingEvidence
} from './lib/markdown-editor-verify/helpers.mjs';

const IDENTITY_EXPRESSION = `(async () => {
  const snapshot = await window.workbench.getSnapshot();
  const workspace = snapshot.workspaces.find((item) => item.mode === 'exam');
  return { id: workspace.id, name: workspace.name };
})()`;

const READABILITY_EXPRESSION = `(() => {
  const content = document.querySelector('.markdown-editor-surface .cm-content');
  const editPane = document.querySelector('.markdown-editor-edit-pane');
  const previewPane = document.querySelector('.markdown-editor-preview-pane');
  const preview = document.querySelector('.markdown-editor-preview');
  const panel = document.querySelector('.markdown-editor-panel');
  if (!content || !editPane || !previewPane || !preview || !panel) return null;
  const styleOf = (el) => getComputedStyle(el);
  const panelRect = panel.getBoundingClientRect();
  const previewRect = preview.getBoundingClientRect();
  return {
    theme: document.documentElement.dataset.theme || null,
    contentColor: styleOf(content).color,
    editBackground: styleOf(editPane).backgroundColor,
    previewColor: styleOf(content).color,
    previewBackground: styleOf(previewPane).backgroundColor,
    previewTextColor: styleOf(preview).color,
    panelWidth: Math.round(panelRect.width),
    panelHeight: Math.round(panelRect.height),
    previewWidth: Math.round(previewRect.width),
    previewHeight: Math.round(previewRect.height),
    overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight
  };
})()`;

const DIALOG_FORM_ERROR_EXPRESSION = `(() => {
  const dialog = document.querySelector('.markdown-create-dialog');
  if (!dialog) return null;
  const error = dialog.querySelector('[role="alert"], .form-error');
  return { text: String(error?.textContent || ''), editorOpen: Boolean(document.querySelector('.markdown-editor-panel')) };
})()`;

function isReadable(readability) {
  return Boolean(
    readability &&
      readability.contentColor &&
      readability.editBackground &&
      readability.contentColor !== readability.editBackground &&
      readability.previewTextColor !== readability.previewBackground &&
      !readability.overflowX &&
      readability.panelWidth > 280 &&
      readability.panelHeight > 260 &&
      readability.previewWidth > 100 &&
      readability.previewHeight > 100
  );
}

async function exists(target) {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${errorMessage(error)}\n`);
    process.exitCode = 1;
    return;
  }
  if (options.help) {
    process.stdout.write(
      '用法：node scripts/verify-markdown-editor.mjs [--skip-build] [--keep-data] [--json] [--out-dir <目录>] [--width 1512] [--height 982] [--timeout 60000]\n'
    );
    return;
  }

  const root = resolveRootFromMetaUrl(import.meta.url);
  const outDir = path.resolve(root, options.outDir);
  const log = createLogger();
  const state = Object.assign(createState(), { keepData: options.keepData });
  const monitor = createMonitor();
  const runner = createCheckRunner({
    onResult: (record) =>
      log(record.ok ? `[ok] ${record.name}` : `[fail] ${record.name}: ${record.error}`)
  });
  const screenshots = [];
  const facts = {};
  const securityCases = {};
  const rejectedPaths = [];
  const startedAt = Date.now();
  const errors = [];
  let instance = null;
  let client = null;
  const alive = () => instance.alive();

  async function launchInstance() {
    const launch = await spawnElectronInstance({
      root,
      dataRoot: state.dataRoot,
      profileDir: state.profileDir,
      log,
      state
    });
    const instanceAlive = createAliveChecker({
      launchState: launch.launchState,
      getClient: () => state.client
    });
    const session = await connectPageSession({
      port: launch.port,
      timeoutMs: options.timeoutMs,
      assertAlive: instanceAlive,
      state,
      monitor,
      log
    });
    await waitForPageReady(session.client, {
      timeoutMs: options.timeoutMs,
      beforePoll: instanceAlive
    });
    await applyViewport(session.client, {
      width: options.width,
      height: options.height,
      timeoutMs: options.timeoutMs
    });
    return {
      launch,
      client: session.client,
      alive: instanceAlive
    };
  }

  async function capture(name) {
    return captureScreenshot(client, {
      filePath: path.join(outDir, name),
      width: options.width,
      height: options.height,
      timeoutMs: options.timeoutMs,
      log
    });
  }

  async function appClose(triggerExpression = 'window.windowControls.close()') {
    return evalPage(
      client,
      `(async () => { try { await (${triggerExpression}); } catch (_) {} return true; })()`,
      5000
    );
  }

  try {
    if (!options.skipBuild) {
      log('[verify] 构建应用…');
      await runBuild(root, { log });
    }
    await verifyBuildOutputs(root);
    await mkdir(outDir, { recursive: true });
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'study-workbench-t18-'));
    state.tempRoot = tempRoot;
    state.dataRoot = path.join(tempRoot, 'data');
    state.profileDir = path.join(tempRoot, 'profile');
    await mkdir(state.dataRoot, { recursive: true });
    await mkdir(state.profileDir, { recursive: true });
    const outsideDir = path.join(tempRoot, 'outside');
    await mkdir(outsideDir, { recursive: true });

    instance = await launchInstance();
    client = instance.client;

    const identity = await evalPage(client, IDENTITY_EXPRESSION, 10000);
    assert(identity && identity.id && identity.name, `无法获取默认工作区：${JSON.stringify(identity)}`);
    const workspaceDir = path.join(state.dataRoot, 'workspaces', 'exam', identity.id);
    const secondWorkspaceName = '隔离工作区B';
    const dossierPath = path.join(workspaceDir, '学习档案.md');
    const createdNotePath = path.join(workspaceDir, 'artifacts', '验收笔记.md');
    const insertedBlock =
      '# 真机 Markdown 验收\n\n| 项目 | 状态 |\n| --- | --- |\n| 公式 | 通过 |\n\n$$\n\\int_0^1 x^2 \\, dx = \\frac{1}{3}\n$$\n\n';

    await navigateToWorkspace(client, 10000);
    await clickWorkspace(client, 10000, alive, identity.name);
    await waitCycle(client, fileButtonExists('学习档案.md'), '默认工作区右侧栏加载', 10000, alive);

    await runner.check('打开学习档案进入 CodeMirror 编辑器，布局可见且载入磁盘内容', async () => {
      await openFileEditor(client, '学习档案.md', 12000, alive);
      const ready = await waitForEditorReady(client, { timeoutMs: 10000, alive });
      assert(ready && ready.path === '学习档案.md', `编辑器路径不符：${JSON.stringify(ready?.path)}`);
      assert(ready.editorText.includes('学习档案'), `编辑器未载入磁盘内容：${ready.editorText.slice(0, 80)}`);
      assert(ready.previewText.length > 0, '编辑器预览区域没有内容');
      const layout = await evalPage(
        client,
        `(() => {
          const panel = document.querySelector('.markdown-editor-panel');
          const content = document.querySelector('.markdown-editor-surface .cm-editor');
          const preview = document.querySelector('.markdown-editor-preview');
          const sidebar = document.querySelector('#chat-right-panel');
          if (!panel || !content || !preview || !sidebar) return null;
          return {
            editable: content.querySelector('.cm-content')?.isContentEditable === true,
            panelWidth: panel.getBoundingClientRect().width,
            panelHeight: panel.getBoundingClientRect().height,
            previewWidth: preview.getBoundingClientRect().width,
            sidebarWidth: sidebar.getBoundingClientRect().width
          };
        })()`
      );
      assert(layout, '编辑器布局节点缺失');
      assert(layout.editable === true, 'CodeMirror 内容区不可编辑');
      assert(layout.panelWidth >= 300 && layout.panelHeight >= 260, `编辑器区域过小：${JSON.stringify(layout)}`);
      assert(layout.previewWidth >= 100, `预览区域过窄：${layout.previewWidth}`);
      assert(layout.sidebarWidth >= 250, `右侧栏未同时显示：${layout.sidebarWidth}`);
    });

    await runner.check('真实输入编辑并实时渲染标题/表格/KaTeX 公式，保存写盘且右侧栏自动刷新', async () => {
      const afterInsert = await insertIntoEditor(client, insertedBlock, { position: 'start' });
      assert(afterInsert.editorText.includes('真机 Markdown 验收'), `真实输入未进入编辑器：${afterInsert.editorText.slice(0, 120)}`);
      assert(afterInsert.status.includes('未保存修改'), `编辑后状态未显示未保存：${afterInsert.status}`);
      await waitForEditorPreview(client, '真机 Markdown 验收', 10000, alive);
      const previewState = await getEditorState(client);
      assert(previewState.headingTexts.includes('真机 Markdown 验收'), `预览标题缺失：${JSON.stringify(previewState.headingTexts)}`);
      assert(previewState.tableCount >= 1, '预览未渲染表格');
      assert(previewState.katexCount >= 1, '预览未渲染 KaTeX 公式');
      facts.tableRendered = true;
      facts.formulaRendered = true;

      await clickEditorSave(client);
      await waitForSavedStatus(client, 12000, alive);
      const diskContent = await readFile(dossierPath, 'utf8');
      assert(diskContent.includes('# 真机 Markdown 验收'), '保存后磁盘文件缺少新增标题');
      assert(diskContent.includes('\\int_0^1') && diskContent.includes('学习档案'), '保存后磁盘内容不完整');
      assert(!diskContent.includes('.tmp'), '磁盘出现临时文件残留');

      await waitCycle(client, previewTextContains('真机 Markdown 验收'), '保存后右侧栏自动刷新', 12000, alive);
      await waitCycle(
        client,
        `(() => { const preview = document.querySelector('#chat-right-panel .workspace-files-preview'); return Boolean(preview && preview.querySelector('.katex') && preview.querySelector('table')); })()`,
        '右侧栏预览渲染公式与表格',
        10000,
        alive
      );
      facts.sidebarRefreshedAfterSave = true;

      const readability = await evalPage(client, READABILITY_EXPRESSION);
      assert(readability && readability.theme === 'dark', `暗色主题未应用：${JSON.stringify(readability)}`);
      assert(isReadable(readability), `暗色编辑器不可读或溢出：${JSON.stringify(readability)}`);
      facts.darkReadable = true;
      screenshots.push(await capture('markdown-editor-dark.png'));
    });

    await runner.check('通过新建对话框创建 artifacts Markdown，Ctrl+S 保存并出现在右侧栏', async () => {
      await openCreateDialog(client);
      await fillCreateDialogAndSubmit(client, 'artifacts/验收笔记.md');
      await waitForEditorOpen(client, { path: 'artifacts/验收笔记.md', timeoutMs: 12000, alive });
      const ready = await waitForEditorReady(client, { timeoutMs: 10000, alive });
      assert(ready.editorText.includes('# 验收笔记'), `新文件初始模板未载入：${ready.editorText.slice(0, 80)}`);

      const appended = '\n- 新建文件编辑通过\n';
      await insertIntoEditor(client, appended, { position: 'end' });
      await waitCycle(
        client,
        `(() => { const preview = document.querySelector('.markdown-editor-preview'); return Boolean(preview && String(preview.textContent || '').includes('新建文件编辑通过')); })()`,
        '新文件实时预览更新',
        8000,
        alive
      );
      await evalPage(
        client,
        `(() => { document.querySelector('.markdown-editor-surface .cm-content')?.focus(); return true; })()`
      );
      await client.send(
        'Input.dispatchKeyEvent',
        { type: 'rawKeyDown', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, nativeVirtualKeyCode: 83, modifiers: 2 },
        { timeoutMs: 5000 }
      );
      await client.send(
        'Input.dispatchKeyEvent',
        { type: 'keyUp', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, nativeVirtualKeyCode: 83, modifiers: 2 },
        { timeoutMs: 5000 }
      );
      await waitForSavedStatus(client, 10000, alive);
      const diskContent = await readFile(createdNotePath, 'utf8');
      assert(diskContent.includes('# 验收笔记') && diskContent.includes('新建文件编辑通过'), '新建文件保存内容不完整');
      facts.createdFileSaved = true;
      facts.ctrlSSaved = true;

      await waitCycle(client, fileButtonExists('验收笔记.md'), '右侧栏出现新建文件', 10000, alive);
      await clickFile(client, 10000, alive, '验收笔记.md');
      await waitCycle(client, previewTextContains('新建文件编辑通过'), '右侧栏预览新建文件', 10000, alive);
    });

    await runner.check('关闭编辑器未保存提示：取消保留，放弃后不写盘', async () => {
      const before = await getEditorState(client);
      assert(before && before.path === 'artifacts/验收笔记.md', `当前编辑器不是新建笔记：${JSON.stringify(before?.path)}`);
      await insertIntoEditor(client, '未保存关闭草稿', { position: 'end' });
      const dirty = await getEditorState(client);
      assert(dirty.status.includes('未保存修改'), `编辑后状态异常：${dirty.status}`);

      await clickSelector(client, '.markdown-editor-close');
      const dialog = await waitForUnsavedDialog(client, 6000, alive);
      assert(dialog.text.includes('有未保存的修改') && dialog.text.includes('验收笔记.md'), `未保存对话框文案不符：${dialog.text}`);
      assert(dialog.buttons.includes('取消') && dialog.buttons.includes('放弃修改') && dialog.buttons.includes('保存并继续'), `未保存对话框按钮缺失：${JSON.stringify(dialog.buttons)}`);
      await clickUnsavedDialogButton(client, '取消');
      await waitCycle(client, `!document.querySelector('.markdown-unsaved-dialog')`, '取消后对话框关闭', 5000, alive);
      const kept = await getEditorState(client);
      assert(kept && kept.editorText.includes('未保存关闭草稿'), '取消后未保存内容丢失');

      await clickSelector(client, '.markdown-editor-close');
      await waitForUnsavedDialog(client, 6000, alive);
      await clickUnsavedDialogButton(client, '放弃修改');
      await waitForEditorClosed(client, 6000, alive);
      const diskContent = await readFile(createdNotePath, 'utf8');
      assert(!diskContent.includes('未保存关闭草稿'), '放弃修改后草稿被错误写盘');
      facts.closeEditorGuard = true;
    });

    await runner.check('切换工作区未保存提示：取消停留当前工作区，放弃后切换且不写盘', async () => {
      await clickSelector(client, 'button[aria-label="新建工作区"]');
      await waitForSelector(client, 'input[aria-label="新建工作区名称"]', '新建工作区表单出现', 6000, alive);
      await setInputValue(client, 'input[aria-label="新建工作区名称"]', secondWorkspaceName);
      const submitted = await evalPage(
        client,
        `(() => {
          const form = document.querySelector('form.inline-form');
          const button = form?.querySelector('button[type="submit"]');
          if (!button) return false;
          button.click();
          return true;
        })()`
      );
      assert(submitted === true, '无法提交新建工作区表单');
      await waitCycle(
        client,
        `(() => { const title = document.querySelector('.chat-page-title'); return Boolean(title && String(title.textContent || '').includes(${JSON.stringify(secondWorkspaceName)})); })()`,
        '新工作区创建并切换',
        10000,
        alive
      );
      await clickWorkspace(client, 10000, alive, identity.name);
      await waitCycle(
        client,
        `(() => { const title = document.querySelector('.chat-page-title'); return Boolean(title && String(title.textContent || '').includes(${JSON.stringify(identity.name)})); })()`,
        '切回默认工作区',
        8000,
        alive
      );
      await waitCycle(client, fileButtonExists('学习档案.md'), '默认工作区文件列表恢复', 10000, alive);

      await openFileEditor(client, '学习档案.md', 12000, alive);
      await waitForEditorReady(client, { timeoutMs: 10000, alive });
      await insertIntoEditor(client, '未保存工作区草稿', { position: 'end' });
      const dirty = await getEditorState(client);
      assert(dirty.status.includes('未保存修改'), '编辑后未标记未保存');

      const clickSecondWorkspace = `(() => {
        const button = [...document.querySelectorAll('.workspace-name-button')].find((item) => item.getAttribute('title') === ${JSON.stringify(secondWorkspaceName)});
        if (!button) return false;
        button.click();
        return true;
      })()`;
      assert((await evalPage(client, clickSecondWorkspace)) === true, '找不到第二工作区按钮');
      const dialog = await waitForUnsavedDialog(client, 6000, alive);
      assert(dialog.buttons.includes('取消') && dialog.buttons.includes('放弃修改'), '切换工作区未弹出保护对话框');
      await clickUnsavedDialogButton(client, '取消');
      await waitCycle(client, `!document.querySelector('.markdown-unsaved-dialog')`, '取消切换后对话框关闭', 5000, alive);
      const stillHere = await evalPage(
        client,
        `(() => { const title = document.querySelector('.chat-page-title'); const editor = document.querySelector('.markdown-editor-panel'); return { title: title ? String(title.textContent || '') : '', editorOpen: Boolean(editor), text: editor?.querySelector('.cm-content')?.innerText || '' }; })()`
      );
      assert(stillHere.title.includes(identity.name) && stillHere.editorOpen && stillHere.text.includes('未保存工作区草稿'), `取消切换后状态异常：${JSON.stringify(stillHere)}`);

      assert((await evalPage(client, clickSecondWorkspace)) === true, '找不到第二工作区按钮（第二次）');
      await waitForUnsavedDialog(client, 6000, alive);
      await clickUnsavedDialogButton(client, '放弃修改');
      await waitCycle(
        client,
        `(() => { const title = document.querySelector('.chat-page-title'); return Boolean(title && String(title.textContent || '').includes(${JSON.stringify(secondWorkspaceName)})); })()`,
        '放弃后切换到第二工作区',
        10000,
        alive
      );
      await waitForEditorClosed(client, 6000, alive);
      const diskContent = await readFile(dossierPath, 'utf8');
      assert(!diskContent.includes('未保存工作区草稿'), '放弃切换后草稿被错误写盘');
      facts.workspaceSwitchGuard = true;

      await clickWorkspace(client, 10000, alive, identity.name);
      await waitCycle(client, fileButtonExists('学习档案.md'), '切回默认工作区准备关窗验证', 10000, alive);
    });

    await runner.check('应用关闭未保存提示：hold 超过兜底超时仍保留窗口，取消不关闭，保存并继续才关闭', async () => {
      await openFileEditor(client, '验收笔记.md', 12000, alive);
      await waitForEditorReady(client, { timeoutMs: 10000, alive });
      await insertIntoEditor(client, '应用关闭前保存的内容', { position: 'end' });
      const dirty = await getEditorState(client);
      assert(dirty.status.includes('未保存修改'), '关窗前未处于未保存状态');

      await appClose();
      const dialog = await waitForUnsavedDialog(client, 6000, alive);
      assert(dialog.text.includes('有未保存的修改') && dialog.text.includes('验收笔记.md'), `关窗未保存提示缺失：${dialog.text}`);
      await sleep(1900);
      assert(instance.launch.child.exitCode === null, '关窗兜底超时在等待用户决定期间强制退出了应用');
      assert(await getUnsavedDialog(client), '等待期间未保存对话框消失');
      screenshots.push(await capture('markdown-editor-unsaved-dark.png'));
      facts.appCloseHoldBeyondFallbackMs = true;

      await clickUnsavedDialogButton(client, '取消');
      await waitCycle(client, `!document.querySelector('.markdown-unsaved-dialog')`, '取消关闭后对话框关闭', 5000, alive);
      await sleep(400);
      assert(instance.launch.child.exitCode === null, '取消关闭后应用仍被关闭');
      const kept = await getEditorState(client);
      assert(kept && kept.editorText.includes('应用关闭前保存的内容'), '取消关闭后编辑内容丢失');
      facts.appCloseCancelStayedOpen = true;

      await appClose();
      await waitForUnsavedDialog(client, 6000, alive);
      await clickUnsavedDialogButton(client, '保存并继续');
      const exited = await waitForChildExit(instance.launch.child, 9000);
      if (!exited) {
        if (instance.launch.child.pid) await killProcessTree(instance.launch.child.pid).catch(() => undefined);
        throw new Error('点击「保存并继续」后应用未在预期时间内关闭');
      }
      instance.client.close();
      state.child = null;
      state.client = null;
      await sleep(350);

      const savedContent = await readFile(createdNotePath, 'utf8');
      assert(savedContent.includes('应用关闭前保存的内容'), '关闭前保存的内容未写盘');
      facts.appCloseSaveAndContinueClosed = true;
      facts.appCloseGuard = true;

      instance = await launchInstance();
      client = instance.client;
      const restartedIdentity = await evalPage(client, IDENTITY_EXPRESSION, 10000);
      assert(restartedIdentity.id === identity.id, '重启后工作区变化');
      await navigateToWorkspace(client, 10000);
      await clickWorkspace(client, 10000, alive, identity.name);
      await waitCycle(
        client,
        `(${fileButtonExists('学习档案.md')}) && (${fileButtonExists('验收笔记.md')})`,
        '重启后右侧栏恢复工作区文件',
        12000,
        alive
      );
      facts.restartedWithSameData = true;
    });

    await runner.check('重启后学习档案与新建笔记内容持久化，预览与公式可再次渲染', async () => {
      await openFileEditor(client, '学习档案.md', 12000, alive);
      const ready = await waitForEditorReady(client, { timeoutMs: 10000, alive });
      assert(ready.editorText.includes('真机 Markdown 验收'), `重启后学习档案未持久化：${ready.editorText.slice(0, 120)}`);
      await waitForEditorPreview(client, '真机 Markdown 验收', 10000, alive);
      const previewState = await getEditorState(client);
      assert(previewState.katexCount >= 1 && previewState.tableCount >= 1, '重启后公式/表格未渲染');
      const diskDossier = await readFile(dossierPath, 'utf8');
      assert(diskDossier.includes('真机 Markdown 验收') && diskDossier.includes('\\int_0^1'), '重启后磁盘内容异常');
      await clickSelector(client, '.markdown-editor-close');
      await waitForEditorClosed(client, 6000, alive);

      await openFileEditor(client, '验收笔记.md', 12000, alive);
      const noteReady = await waitForEditorReady(client, { timeoutMs: 10000, alive });
      assert(noteReady.editorText.includes('新建文件编辑通过'), '重启后新建笔记编辑内容未持久化');
      assert(noteReady.editorText.includes('应用关闭前保存的内容'), '重启后关窗前保存内容未持久化');
      const diskNote = await readFile(createdNotePath, 'utf8');
      assert(diskNote.includes('新建文件编辑通过') && diskNote.includes('应用关闭前保存的内容'), '重启后磁盘笔记内容不完整');
      await clickSelector(client, '.markdown-editor-close');
      await waitForEditorClosed(client, 6000, alive);
      facts.persistenceAfterRestart = true;
      facts.restartRenderingVerified = true;
    });

    await runner.check('越界路径不可创建/保存，符号链接与只读资料库被拒绝且不产生外部文件', async () => {
      const pathCases = [
        '../escape.md',
        'artifacts/../../escape.md',
        '/abs-escape.md',
        'C:/abs-escape.md',
        'artifacts\\backslash-escape.md',
        'library/digested/escape.md',
        'artifacts/not-markdown.txt'
      ];
      for (const badPath of pathCases) {
        const result = await callRejected(
          client,
          `window.workbench.createMarkdownFile({ mode: 'exam', workspaceId: ${JSON.stringify(identity.id)}, path: ${JSON.stringify(badPath)}, content: '# escape' })`
        );
        rejectedPaths.push({ api: 'createMarkdownFile', path: badPath, ...result });
        assert(result.rejected === true, `越界路径未被拒绝：${badPath}`);
        assert(result.message && !/EACCES|EPERM|ENOENT|Error:/i.test(result.message), `错误信息不可读或泄漏底层信息：${result.message}`);
      }
      const saveRejected = await callRejected(
        client,
        `window.workbench.saveMarkdownFile({ mode: 'exam', workspaceId: ${JSON.stringify(identity.id)}, path: '../escape.md', content: '# escape', expectedRevision: '${'a'.repeat(64)}' })`
      );
      rejectedPaths.push({ api: 'saveMarkdownFile', path: '../escape.md', ...saveRejected });
      assert(saveRejected.rejected === true, '越界保存未被拒绝');

      const linkPath = path.join(workspaceDir, 'artifacts', 'linked-outside');
      let linkCreated = false;
      try {
        await symlink(outsideDir, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
        linkCreated = true;
      } catch (error) {
        log(`[verify][warn] 无法创建符号链接/目录联接，跳过符号链接写入用例：${errorMessage(error)}`);
      }
      if (linkCreated) {
        const linkedRejected = await callRejected(
          client,
          `window.workbench.createMarkdownFile({ mode: 'exam', workspaceId: ${JSON.stringify(identity.id)}, path: 'artifacts/linked-outside/escape.md', content: '# escape' })`
        );
        rejectedPaths.push({ api: 'createMarkdownFile', path: 'artifacts/linked-outside/escape.md', ...linkedRejected });
        assert(linkedRejected.rejected === true, '符号链接路径未被拒绝');
        assert(
          linkedRejected.message.includes('符号链接') || linkedRejected.message.includes('重解析点'),
          `符号链接错误信息不可读：${linkedRejected.message}`
        );
        await rm(linkPath, { force: true, recursive: false }).catch(() => undefined);
      }
      securityCases.symlinkRejected = linkCreated ? true : 'skipped-no-privilege';
      facts.symlinkCaseSkipped = !linkCreated;

      await openCreateDialog(client);
      await fillCreateDialogAndSubmit(client, '../ui-escape.md');
      await waitCycle(
        client,
        `(() => { const dialog = document.querySelector('.markdown-create-dialog'); return Boolean(dialog && dialog.querySelector('.form-error, [role="alert"]')); })()`,
        '新建对话框展示越界错误',
        6000,
        alive
      );
      const dialogError = await evalPage(client, DIALOG_FORM_ERROR_EXPRESSION);
      assert(dialogError && dialogError.editorOpen === false && dialogError.text.length > 0, `越界新建对话框行为异常：${JSON.stringify(dialogError)}`);
      securityCases.uiOutsidePathMessage = dialogError.text;
      const cancelClicked = await evalPage(
        client,
        `(() => {
          const dialog = document.querySelector('.markdown-create-dialog');
          const button = [...dialog.querySelectorAll('button')].find((item) => String(item.textContent || '').trim() === '取消');
          if (!button) return false;
          button.click();
          return true;
        })()`
      );
      assert(cancelClicked === true, '无法关闭越界新建对话框');
      await waitCycle(client, `!document.querySelector('.markdown-create-dialog')`, '越界新建对话框关闭', 5000, alive);

      const outsideFiles = [
        path.join(outsideDir, 'escape.md'),
        path.join(tempRoot, 'escape.md'),
        path.join(tempRoot, 'ui-escape.md'),
        path.join(workspaceDir, 'escape.md')
      ];
      const leaked = [];
      for (const target of outsideFiles) {
        if (await exists(target)) leaked.push(path.basename(target));
      }
      assert(leaked.length === 0, `越界写入生成了文件：${JSON.stringify(leaked)}`);
      securityCases.outsideRejected = true;
      securityCases.outsideFileNotCreated = true;
      securityCases.backslashRejected = true;
      securityCases.absoluteRejected = true;
      securityCases.traversalRejected = true;
      securityCases.libraryReadOnlyRejected = true;
    });

    await runner.check('亮色/暗色主题编辑器可读、无横向溢出并完成截图', async () => {
      await evalPage(
        client,
        `(async () => { await window.workbench.setTheme({ theme: 'light' }); return true; })()`,
        10000
      );
      await reloadPage(client, { timeoutMs: options.timeoutMs });
      await waitForPageReady(client, { timeoutMs: options.timeoutMs, beforePoll: alive });
      await applyViewport(client, {
        width: options.width,
        height: options.height,
        timeoutMs: options.timeoutMs
      });
      await navigateToWorkspace(client, 10000);
      await clickWorkspace(client, 10000, alive, identity.name);
      await waitCycle(client, fileButtonExists('学习档案.md'), '亮色主题右侧栏恢复', 10000, alive);
      await openFileEditor(client, '学习档案.md', 12000, alive);
      await waitForEditorReady(client, { timeoutMs: 10000, alive });
      await waitForEditorPreview(client, '真机 Markdown 验收', 10000, alive);
      await sleep(250);
      const light = await evalPage(client, READABILITY_EXPRESSION);
      assert(light && light.theme === 'light', `亮色主题未应用：${JSON.stringify(light)}`);
      assert(isReadable(light), `亮色编辑器不可读或溢出：${JSON.stringify(light)}`);
      facts.lightReadable = true;
      screenshots.push(await capture('markdown-editor-light.png'));
      await clickSelector(client, '.markdown-editor-close');
      await waitForEditorClosed(client, 6000, alive);
    });

    await runner.check('运行期无未捕获异常、控制台/日志错误、外网请求或额外对话框', async () => {
      assert(monitor.exceptions.length === 0, `页面异常：${JSON.stringify(monitor.exceptions)}`);
      assert(monitor.consoleErrors.length === 0, `控制台错误：${JSON.stringify(monitor.consoleErrors)}`);
      assert(monitor.logErrors.length === 0, `日志错误：${JSON.stringify(monitor.logErrors)}`);
      assert(monitor.dialogs.length === 0, `意外对话框：${JSON.stringify(monitor.dialogs)}`);
      assert(monitor.externalRequests.length === 0, `检测到外部请求：${JSON.stringify(monitor.externalRequests)}`);
    });
  } catch (error) {
    errors.push({ stage: 'verification', message: errorMessage(error) });
    log(`[verify] 验证中断：${errorMessage(error)}`);
  } finally {
    const cleanupErrors = await cleanupRuntime(state, { log }).catch((error) => [
      { stage: 'cleanup', message: errorMessage(error) }
    ]);
    errors.push(...cleanupErrors);
  }

  let ok = errors.length === 0 && runner.checks.every((check) => check.ok);
  const result = {
    ok,
    ticket: 18,
    feature: 'markdown-editor',
    generatedAt: new Date().toISOString(),
    durationMs: Date.now() - startedAt,
    options: {
      width: options.width,
      height: options.height,
      skipBuild: options.skipBuild,
      timeoutMs: options.timeoutMs,
      keepData: options.keepData,
      outDir: options.outDir
    },
    dataRetained: Boolean(options.keepData),
    checks: runner.checks,
    screenshots: screenshots.map((shot) => ({
      path: path.relative(root, shot.path).split(path.sep).join('/'),
      width: shot.width,
      height: shot.height,
      bytes: shot.bytes
    })),
    facts,
    securityCases: {
      ...securityCases,
      rejectedPaths
    },
    diagnostics: {
      externalRequests: [...new Set(monitor.externalRequests)],
      requestsObserved: monitor.requests.length,
      exceptions: monitor.exceptions,
      consoleErrors: monitor.consoleErrors,
      logErrors: monitor.logErrors,
      dialogs: monitor.dialogs
    },
    errors
  };
  const published = await writePassingEvidence(root, result, ok);
  ok = published.ok;
  result.ok = ok;
  if (options.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    process.stdout.write(
      `${ok ? 'Markdown 编辑器真机验证通过' : 'Markdown 编辑器真机验证失败'}：${runner.checks.filter((check) => check.ok).length}/${runner.checks.length} 项检查，${screenshots.length} 张截图\n`
    );
  }
  process.exitCode = ok ? 0 : 1;
}

if (isMainModule(import.meta.url)) {
  await main();
}
