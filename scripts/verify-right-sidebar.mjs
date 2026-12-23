#!/usr/bin/env node
// Ticket 17 真机 Electron 验证：右侧栏实时预览、HTML 沙箱、宽度调整、工作区隔离、明暗主题。
// 用法：node scripts/verify-right-sidebar.mjs [--skip-build] [--keep-data] [--json]
//   [--out-dir docs/ui/screenshots] [--width 1512] [--height 982] [--timeout 60000]

import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  assert,
  captureScreenshot,
  createCheckRunner,
  errorMessage,
  evaluate,
  isMainModule,
  resolveRootFromMetaUrl,
  runBuild,
  sleep,
  verifyBuildOutputs
} from './lib/electron-harness.mjs';
import { navigateToWorkspace, reloadPage } from './lib/chat-markdown-verify/browser.mjs';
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
import {
  PNG_1X1,
  clickFile,
  clickWorkspace,
  createMonitor,
  fileButtonExists,
  minimalPdfBuffer,
  parseArgs,
  previewTextContains,
  verifyPdfPreview,
  waitCycle,
  writePassingEvidence
} from './lib/right-sidebar-verify/helpers.mjs';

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
    process.stdout.write('用法：node scripts/verify-right-sidebar.mjs [--skip-build] [--keep-data] [--json] [--out-dir <目录>] [--width 1512] [--height 982] [--timeout 60000]\n');
    return;
  }
  const root = resolveRootFromMetaUrl(import.meta.url);
  const outDir = path.resolve(root, options.outDir);
  const log = createLogger();
  const state = Object.assign(createState(), { keepData: options.keepData });
  const monitor = createMonitor();
  const runner = createCheckRunner({
    onResult: (record) => log(record.ok ? `[ok] ${record.name}` : `[fail] ${record.name}: ${record.error}`)
  });
  const screenshots = [];
  const securityCases = {};
  const startedAt = Date.now();
  const errors = [];

  try {
    if (!options.skipBuild) {
      log('[verify] 构建应用…');
      await runBuild(root, { log });
    }
    await verifyBuildOutputs(root);
    await mkdir(outDir, { recursive: true });
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'study-workbench-t17-'));
    state.tempRoot = tempRoot;
    state.dataRoot = path.join(tempRoot, 'data');
    state.profileDir = path.join(tempRoot, 'profile');
    await mkdir(state.dataRoot, { recursive: true });
    await mkdir(state.profileDir, { recursive: true });

    const launch = await spawnElectronInstance({
      root,
      dataRoot: state.dataRoot,
      profileDir: state.profileDir,
      log,
      state
    });
    const alive = createAliveChecker({ launchState: launch.launchState, getClient: () => state.client });
    const { client } = await connectPageSession({
      port: launch.port,
      timeoutMs: options.timeoutMs,
      assertAlive: alive,
      state,
      monitor,
      log
    });
    await waitForPageReady(client, { timeoutMs: options.timeoutMs, beforePoll: alive });
    await applyViewport(client, {
      width: options.width,
      height: options.height,
      timeoutMs: options.timeoutMs
    });
    const capture = (name) =>
      captureScreenshot(client, {
        filePath: path.join(outDir, name),
        width: options.width,
        height: options.height,
        timeoutMs: options.timeoutMs,
        log
      });

    const identity = await evaluate(
      client,
      `(async () => {
        const snapshot = await window.workbench.getSnapshot();
        const workspace = snapshot.workspaces.find((item) => item.mode === 'exam');
        return { id: workspace.id, name: workspace.name };
      })()`,
      { awaitPromise: true, returnByValue: true, timeoutMs: 10000 }
    );
    const workspaceDir = path.join(state.dataRoot, 'workspaces', 'exam', identity.id);
    await mkdir(path.join(workspaceDir, 'artifacts'), { recursive: true });
    await mkdir(path.join(workspaceDir, 'library', 'sources', 'demo'), { recursive: true });
    await mkdir(path.join(workspaceDir, 'library', 'digested'), { recursive: true });
    await writeFile(path.join(workspaceDir, '学习档案.md'), '# 学习档案\n\n右侧栏学习档案预览。\n', 'utf8');
    await writeFile(path.join(workspaceDir, 'artifacts', '复习笔记.md'), '# 复习笔记\n\n**重点**：实时刷新。\n', 'utf8');
    await writeFile(
      path.join(workspaceDir, 'artifacts', 'sandbox.html'),
      '<!doctype html><html><head><meta http-equiv="refresh" content="0;url=https://example.invalid/escape"></head><body><h1>HTML 沙箱预览</h1><a href="https://example.invalid/link" target="_self">escape</a><script>parent.postMessage("html-sandbox-pwned", "*");</script></body></html>',
      'utf8'
    );
    await writeFile(path.join(workspaceDir, 'artifacts', '示意图.png'), Buffer.from(PNG_1X1, 'base64'));
    await writeFile(path.join(workspaceDir, 'artifacts', '待删除.md'), '# 待删除\n\n临时文件。\n', 'utf8');
    await writeFile(path.join(workspaceDir, 'artifacts', 'paper.pdf'), minimalPdfBuffer());
    await writeFile(path.join(workspaceDir, 'library', 'sources', 'demo', '课堂资料.md'), '# 课堂资料\n\n来源资料预览。\n', 'utf8');
    await writeFile(path.join(workspaceDir, 'library', 'digested', 'demo.md'), '# 消化产物\n\n消化结果预览。\n', 'utf8');
    await writeFile(path.join(workspaceDir, 'library', 'INDEX.md'), '# 资料库索引\n\n- 索引专用标记\n', 'utf8');

    await navigateToWorkspace(client, 10000);

    await runner.check('右侧栏默认展开并实时监听工作区文件', async () => {
      await waitCycle(
        client,
        fileButtonExists('学习档案.md') && fileButtonExists('复习笔记.md'),
        '右侧栏文件列表加载',
        options.timeoutMs,
        alive
      );
      const list = await evaluate(
        client,
        `(() => ({ hasInternal: [...document.querySelectorAll('#chat-right-panel button')].some((b) => (b.textContent || '').includes('workspace.json')) }))()`,
        { awaitPromise: false, returnByValue: true, timeoutMs: 5000 }
      );
      assert(list.hasInternal === false, '右侧栏不应展示 workspace.json 等内部文件');
    });

    await runner.check('Markdown / 图片 / 资料库来源与消化产物预览', async () => {
      await clickFile(client, 8000, alive, '学习档案.md');
      await waitCycle(client, previewTextContains('右侧栏学习档案预览'), '学习档案 Markdown 预览', 8000, alive);
      await clickFile(client, 8000, alive, '复习笔记.md');
      await waitCycle(client, previewTextContains('重点：实时刷新'), '复习笔记 Markdown 预览', 8000, alive);
      const strong = await evaluate(
        client,
        `(() => { const el = document.querySelector('#chat-right-panel .workspace-files-preview strong'); return el ? el.textContent : null; })()`,
        { awaitPromise: false, returnByValue: true, timeoutMs: 5000 }
      );
      assert(strong === '重点', `Markdown 未渲染为强强调节点：${strong}`);

      await clickFile(client, 8000, alive, '示意图.png');
      await waitCycle(
        client,
        `(() => { const img = document.querySelector('#chat-right-panel img'); return Boolean(img && String(img.getAttribute('src') || '').startsWith('blob:')); })()`,
        '图片 blob 预览',
        8000,
        alive
      );
      await clickFile(client, 8000, alive, '课堂资料.md');
      await waitCycle(client, previewTextContains('来源资料预览'), '资料库来源资料预览', 8000, alive);
      await clickFile(client, 8000, alive, 'demo.md');
      await waitCycle(client, previewTextContains('消化结果预览'), '资料库消化产物预览', 8000, alive);
      await clickFile(client, 8000, alive, 'INDEX.md');
      await waitCycle(client, previewTextContains('索引专用标记'), '资料库索引预览', 8000, alive);
    });

    await runner.check('HTML 在无脚本、无同源、带 CSP 的沙箱中预览', async () => {
      await evaluate(
        client,
        `(() => { window.__rightSidebarMessages = []; window.addEventListener('message', (event) => window.__rightSidebarMessages.push(event.data)); return true; })()`,
        { awaitPromise: false, returnByValue: true, timeoutMs: 5000 }
      );
      await clickFile(client, 8000, alive, 'sandbox.html');
      await waitCycle(
        client,
        `Boolean(document.querySelector('#chat-right-panel iframe'))`,
        'HTML iframe 渲染',
        8000,
        alive
      );
      await sleep(500);
      const inspection = await evaluate(
        client,
        `(() => {
          const iframe = document.querySelector('#chat-right-panel iframe');
          if (!iframe) return null;
          let contentDocument = null;
          try { contentDocument = iframe.contentDocument; } catch { contentDocument = 'blocked'; }
          return {
            sandbox: iframe.getAttribute('sandbox'),
            hasSrc: iframe.hasAttribute('src'),
            srcdoc: iframe.getAttribute('srcdoc') || '',
            referrerPolicy: iframe.getAttribute('referrerpolicy'),
            contentDocumentIsNull: contentDocument === null,
            messages: window.__rightSidebarMessages || []
          };
        })()`,
        { awaitPromise: false, returnByValue: true, timeoutMs: 5000 }
      );
      assert(inspection, '找不到 HTML iframe');
      securityCases.htmlSandboxAttributeEmpty = inspection.sandbox === '';
      securityCases.htmlNoSrcAttribute = inspection.hasSrc === false;
      securityCases.htmlCspPresent = inspection.srcdoc.includes("default-src 'none'");
      securityCases.htmlScriptBlocked = Array.isArray(inspection.messages) && inspection.messages.length === 0;
      securityCases.htmlCrossOriginIsolated = inspection.contentDocumentIsNull === true;
      assert(inspection.sandbox === '', `iframe sandbox 必须为空字符串，实际 ${inspection.sandbox}`);
      assert(inspection.hasSrc === false, 'iframe 不允许 src 属性');
      assert(securityCases.htmlCspPresent, 'iframe srcdoc 缺少 CSP');
      assert(securityCases.htmlScriptBlocked, `HTML 脚本发生执行：${JSON.stringify(inspection.messages)}`);
      assert(securityCases.htmlCrossOriginIsolated, 'iframe 应与父页面不同源（contentDocument 应为 null）');
      assert(
        inspection.referrerPolicy === 'no-referrer',
        `referrerpolicy 应为 no-referrer，实际 ${inspection.referrerPolicy}`
      );
      await rm(path.join(workspaceDir, 'artifacts', 'sandbox.html'));
    });

    await runner.check('PDF 在右侧栏内嵌预览并完成渲染', async () => {
      await verifyPdfPreview({ client, alive, timeoutMs: options.timeoutMs, securityCases, screenshots, capture });
    });

    await runner.check('外部修改、重命名、删除自动刷新列表与预览', async () => {
      await clickFile(client, 8000, alive, '复习笔记.md');
      await waitCycle(client, previewTextContains('重点：实时刷新'), '复习笔记初始预览', 8000, alive);
      await writeFile(
        path.join(workspaceDir, 'artifacts', '复习笔记.md'),
        '# 复习笔记（已更新）\n\n**重点**：外部磁盘修改已自动刷新。\n',
        'utf8'
      );
      await waitCycle(client, previewTextContains('外部磁盘修改已自动刷新'), '外部修改自动刷新预览', 8000, alive);
      await rename(
        path.join(workspaceDir, 'artifacts', '待删除.md'),
        path.join(workspaceDir, 'artifacts', '待删除-重命名.md')
      );
      await waitCycle(
        client,
        `(${fileButtonExists('待删除-重命名.md')}) && !(${fileButtonExists('待删除.md')})`,
        '外部重命名同步列表',
        8000,
        alive
      );
      await rm(path.join(workspaceDir, 'artifacts', '待删除-重命名.md'));
      await waitCycle(
        client,
        `!(${fileButtonExists('待删除-重命名.md')})`,
        '外部删除同步列表',
        8000,
        alive
      );
    });

    await runner.check('应用内导入资料后右侧栏实时出现资料库来源', async () => {
      await evaluate(
        client,
        `(async () => {
          await window.workbench.importLibraryFiles({
            mode: 'exam',
            workspaceId: ${JSON.stringify(identity.id)},
            files: [{ name: '新导入资料.txt', bytes: new TextEncoder().encode('应用内导入资料内容') }]
          });
          return true;
        })()`,
        { awaitPromise: true, returnByValue: true, timeoutMs: 15000 }
      );
      await waitCycle(client, fileButtonExists('新导入资料.txt'), '应用内导入后右侧栏刷新', 10000, alive);
      await clickFile(client, 8000, alive, '新导入资料.txt');
      await waitCycle(client, previewTextContains('应用内导入资料内容'), '导入资料文本预览', 8000, alive);
    });

    await runner.check('右侧栏支持键盘与指针调整宽度', async () => {
      await clickFile(client, 8000, alive, '复习笔记.md');
      await waitCycle(client, previewTextContains('外部磁盘修改已自动刷新'), '截图前预览就绪', 8000, alive);
      const initial = await evaluate(
        client,
        `(() => { const panel = document.querySelector('#chat-right-panel'); const separator = document.querySelector('.chat-right-panel-resizer'); return { width: panel.getBoundingClientRect().width, value: Number(separator.getAttribute('aria-valuenow')), role: separator.getAttribute('role') }; })()`,
        { awaitPromise: false, returnByValue: true, timeoutMs: 5000 }
      );
      assert(initial.role === 'separator', '拖动手柄 role 应为 separator');
      await evaluate(
        client,
        `(() => { document.querySelector('.chat-right-panel-resizer').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })); return true; })()`,
        { awaitPromise: false, returnByValue: true, timeoutMs: 5000 }
      );
      await sleep(250);
      const afterKey = await evaluate(
        client,
        `(() => { const panel = document.querySelector('#chat-right-panel'); return panel.getBoundingClientRect().width; })()`,
        { awaitPromise: false, returnByValue: true, timeoutMs: 5000 }
      );
      assert(afterKey >= initial.width + 23, `键盘 ArrowLeft 未加宽：${initial.width} -> ${afterKey}`);
      await evaluate(
        client,
        `(() => {
          const separator = document.querySelector('.chat-right-panel-resizer');
          const rect = separator.getBoundingClientRect();
          const startX = rect.left + rect.width / 2;
          separator.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: startX, pointerId: 7, pointerType: 'mouse', button: 0 }));
          window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: startX - 70, pointerId: 7, pointerType: 'mouse' }));
          window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: startX - 70, pointerId: 7, pointerType: 'mouse' }));
          return true;
        })()`,
        { awaitPromise: false, returnByValue: true, timeoutMs: 5000 }
      );
      await sleep(250);
      const afterDrag = await evaluate(
        client,
        `(() => { const panel = document.querySelector('#chat-right-panel'); const separator = document.querySelector('.chat-right-panel-resizer'); return { width: panel.getBoundingClientRect().width, value: Number(separator.getAttribute('aria-valuenow')) }; })()`,
        { awaitPromise: false, returnByValue: true, timeoutMs: 5000 }
      );
      assert(afterDrag.width >= afterKey + 60, `指针拖动未加宽：${afterKey} -> ${afterDrag.width}`);
      await evaluate(
        client,
        `(() => { document.querySelector('.chat-right-panel-toggle').click(); return true; })()`,
        { awaitPromise: false, returnByValue: true, timeoutMs: 5000 }
      );
      await waitCycle(
        client,
        `(() => { const button = document.querySelector('.chat-right-panel-toggle'); return Boolean(button && button.getAttribute('aria-expanded') === 'false' && button.getAttribute('aria-controls') === 'chat-right-panel'); })()`,
        '折叠右侧栏状态',
        5000,
        alive
      );
      await waitCycle(client, `!document.querySelector('#chat-right-panel')`, '折叠后右侧栏卸载', 5000, alive);
      await evaluate(
        client,
        `(() => { document.querySelector('.chat-right-panel-toggle').click(); return true; })()`,
        { awaitPromise: false, returnByValue: true, timeoutMs: 5000 }
      );
      await waitCycle(client, `Boolean(document.querySelector('#chat-right-panel .workspace-files-preview'))`, '展开后右侧栏恢复', 5000, alive);
      const restored = await evaluate(
        client,
        `(() => { const separator = document.querySelector('.chat-right-panel-resizer'); return separator ? Number(separator.getAttribute('aria-valuenow')) : null; })()`,
        { awaitPromise: false, returnByValue: true, timeoutMs: 5000 }
      );
      assert(restored === afterDrag.value, `折叠展开后宽度未恢复：${restored} != ${afterDrag.value}`);
      await clickFile(client, 8000, alive, '复习笔记.md');
      await waitCycle(client, previewTextContains('外部磁盘修改已自动刷新'), '调宽截图预览就绪', 8000, alive);
      screenshots.push(await capture('right-sidebar-resized-dark.png'));
    });

    await runner.check('切换工作区后右侧栏只显示当前工作区文件', async () => {
      const created = await evaluate(
        client,
        `(async () => {
          const snapshot = await window.workbench.createWorkspace({ mode: 'exam', name: '隔离工作区B' });
          const workspace = snapshot.workspaces.find((item) => item.name === '隔离工作区B');
          return { snapshot, id: workspace.id };
        })()`,
        { awaitPromise: true, returnByValue: true, timeoutMs: 10000 }
      );
      const workspaceB = path.join(state.dataRoot, 'workspaces', 'exam', created.id);
      await mkdir(path.join(workspaceB, 'artifacts'), { recursive: true });
      await writeFile(path.join(workspaceB, '学习档案.md'), '# 学习档案\n\nB工作区专属档案内容。\n', 'utf8');
      await writeFile(path.join(workspaceB, 'artifacts', '仅B可见.md'), '# 仅B可见\n\nB工作区专属产物。\n', 'utf8');
      await reloadPage(client, { timeoutMs: options.timeoutMs });
      await waitForPageReady(client, { timeoutMs: options.timeoutMs, beforePoll: alive });
      await navigateToWorkspace(client, 10000);
      await clickWorkspace(client, 10000, alive, identity.name);
      await waitCycle(client, fileButtonExists('复习笔记.md'), '切回工作区A右侧栏列表', 8000, alive);
      const aFiles = await evaluate(
        client,
        `(() => ({ text: document.querySelector('#chat-right-panel').textContent || '' }))()`,
        { awaitPromise: false, returnByValue: true, timeoutMs: 5000 }
      );
      assert(!aFiles.text.includes('仅B可见.md'), '工作区A不应显示工作区B的文件');
      await clickWorkspace(client, 10000, alive, '隔离工作区B');
      await waitCycle(client, fileButtonExists('仅B可见.md'), '工作区B右侧栏列表', 8000, alive);
      await clickFile(client, 8000, alive, '仅B可见.md');
      await waitCycle(client, previewTextContains('B工作区专属产物'), '工作区B产物预览', 8000, alive);
      const bText = await evaluate(
        client,
        `(() => ({ text: document.querySelector('#chat-right-panel').textContent || '' }))()`,
        { awaitPromise: false, returnByValue: true, timeoutMs: 5000 }
      );
      assert(!bText.text.includes('外部磁盘修改已自动刷新'), '工作区B不应显示工作区A的预览内容');
      assert(!bText.text.includes('复习笔记.md') && !bText.text.includes('待删除'), '工作区B不应列出工作区A的文件');
      screenshots.push(await capture('right-sidebar-workspace-b-dark.png'));
    });

    await runner.check('暗色与亮色主题右侧栏截图与无横向溢出', async () => {
      await clickWorkspace(client, 10000, alive, identity.name);
      await waitCycle(client, fileButtonExists('复习笔记.md'), '切回工作区A', 8000, alive);
      await clickFile(client, 8000, alive, '复习笔记.md');
      await waitCycle(client, previewTextContains('外部磁盘修改已自动刷新'), '暗色截图预览', 8000, alive);
      const darkInfo = await evaluate(
        client,
        `(() => ({ theme: document.documentElement.dataset.theme, overflow: document.documentElement.scrollWidth > window.innerWidth + 1 }))()`,
        { awaitPromise: false, returnByValue: true, timeoutMs: 5000 }
      );
      assert(darkInfo.theme === 'dark', `暗色主题未应用：${darkInfo.theme}`);
      assert(darkInfo.overflow === false, '暗色主题出现横向溢出');
      screenshots.push(await capture('right-sidebar-dark.png'));
      await evaluate(
        client,
        '(async () => { await window.workbench.setTheme({ theme: "light" }); return true; })()',
        { awaitPromise: true, returnByValue: true, timeoutMs: 10000 }
      );
      await reloadPage(client, { timeoutMs: options.timeoutMs });
      await waitForPageReady(client, { timeoutMs: options.timeoutMs, beforePoll: alive });
      await navigateToWorkspace(client, 10000);
      await clickWorkspace(client, 10000, alive, identity.name);
      await clickFile(client, 8000, alive, '复习笔记.md');
      await waitCycle(client, previewTextContains('外部磁盘修改已自动刷新'), '亮色截图预览', 8000, alive);
      const lightInfo = await evaluate(
        client,
        `(() => ({ theme: document.documentElement.dataset.theme, overflow: document.documentElement.scrollWidth > window.innerWidth + 1 }))()`,
        { awaitPromise: false, returnByValue: true, timeoutMs: 5000 }
      );
      assert(lightInfo.theme === 'light', `亮色主题未应用：${lightInfo.theme}`);
      assert(lightInfo.overflow === false, '亮色主题出现横向溢出');
      screenshots.push(await capture('right-sidebar-light.png'));
    });

    await runner.check('运行期无未捕获异常、外网请求或对话框', async () => {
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
    ticket: 17,
    feature: 'right-sidebar-file-viewer',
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
      ...shot,
      path: path.relative(root, shot.path).split(path.sep).join('/')
    })),
    securityCases,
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
      `${ok ? '右侧栏真机验证通过' : '右侧栏真机验证失败'}：${runner.checks.filter((check) => check.ok).length}/${runner.checks.length} 项检查，${screenshots.length} 张截图\n`
    );
  }
  process.exitCode = ok ? 0 : 1;
}

if (isMainModule(import.meta.url)) {
  await main();
}
