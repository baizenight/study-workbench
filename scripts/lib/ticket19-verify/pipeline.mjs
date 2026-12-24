import { mkdir, mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { assert, errorMessage, runBuild, verifyBuildOutputs } from '../electron-harness.mjs';
import { cleanupRuntime, waitForCondition } from '../digest-verify/runtime.mjs';
import { uniqueSorted, isExternalUrl } from '../chat-markdown-verify/helpers.mjs';
import { openFileEditor, waitForEditorOpen } from '../markdown-editor-verify/helpers.mjs';
import { clickButtonByTextExpression } from '../chat-model-verify/probes.mjs';
import { startTicket19MockServer } from './mock-openai.mjs';
import { ADD_IMAGE_EXPRESSION, ev, openApp, openWorkspace, sendMessage } from './browser.mjs';
import { shot } from './screenshots.mjs';

const SECRET = 'SECRET 学习档案私有内容：我的薄弱点是电磁感应。';
const NOTES_MARKER = 'NOTES_MARKER 链式法则薄弱点。';
const ADD_NOTES_EXPRESSION = String.raw`(() => {
  const file=new File([${JSON.stringify(NOTES_MARKER + '\n第二段：链式法则。\n')}],'notes.txt',{type:'text/plain'});
  const dt=new DataTransfer(); dt.items.add(file); const input=document.querySelector('input[aria-label="选择附件文件"]'); if(!input)return false;
  input.files=dt.files; input.dispatchEvent(new Event('change',{bubbles:true})); return true;
})()`;
function verifyDiagnostics(ctx, server) {
  const external = uniqueSorted([...ctx.monitor.externalRequests, ...ctx.monitor.requests.filter(isExternalUrl)]);
  assert(external.length === 0, `存在外部请求：${external.join(', ')}`);
  assert(ctx.monitor.exceptions.length === 0, `页面异常：${JSON.stringify(ctx.monitor.exceptions)}`);
  assert(ctx.monitor.consoleErrors.length === 0, `控制台错误：${JSON.stringify(ctx.monitor.consoleErrors)}`);
  assert(ctx.monitor.logErrors.length === 0, `日志错误：${JSON.stringify(ctx.monitor.logErrors)}`);
  assert(ctx.monitor.dialogs.length === 0, '出现意外对话框');
  ctx.evidence.network = {
    requests: uniqueSorted(ctx.monitor.requests),
    externalRequests: external,
    mockModelRequests: server.requests.length
  };
}

async function selectDossierSegment(ctx) {
  await ev(ctx.client, `(() => { const b=document.querySelector('button[aria-label="引用资料"]'); if (!b) return false; b.click(); return true; })()`, ctx.options.timeoutMs);
  await waitForCondition(ctx.client, `Boolean(document.querySelector('[role="dialog"]'))`, { timeoutMs:ctx.options.timeoutMs, description:'引用选择器', beforePoll:ctx.assertAlive });
  await ev(ctx.client, `(() => { const d=document.querySelector('[role="dialog"]'); const b=Array.from(d.querySelectorAll('button')).find(x=>x.getAttribute('aria-label')==='选择资料 学习档案'); if (!b) return false; b.click(); return true; })()`, ctx.options.timeoutMs);
  await waitForCondition(ctx.client, `Boolean(Array.from(document.querySelector('[role="dialog"]').querySelectorAll('button')).find(x=>x.getAttribute('aria-label')==='引用 学习档案 第 2 段'))`, { timeoutMs:ctx.options.timeoutMs, description:'档案第2段', beforePoll:ctx.assertAlive });
  await ev(ctx.client, `Array.from(document.querySelector('[role="dialog"]').querySelectorAll('button')).find(x=>x.getAttribute('aria-label')==='引用 学习档案 第 2 段').click()`, ctx.options.timeoutMs);
  await ev(ctx.client, `Array.from(document.querySelector('[role="dialog"]').querySelectorAll('button')).find(x=>(x.textContent||'').trim()==='关闭')?.click()`, ctx.options.timeoutMs);
}

async function setTheme(ctx, theme) {
  const label = theme === 'light' ? '切换到浅色主题' : '切换到深色主题';
  await ev(ctx.client, `Array.from(document.querySelectorAll('button')).find(x=>x.getAttribute('aria-label')===${JSON.stringify(label)})?.click()`, ctx.options.timeoutMs);
  await waitForCondition(ctx.client, `document.documentElement.dataset.theme===${JSON.stringify(theme)}`, { timeoutMs:ctx.options.timeoutMs, description:`切换${theme}`, beforePoll:ctx.assertAlive });
}

function assertCitationEvidence(ctx, requests, marker, expectedCitation, actualAnswer) {
  const first = requests[0];
  const final = requests.at(-1);
  assert(requests.length >= 2 && first?.hasLibrarySearchTool, '缺少 library_search 工具往返');
  assert(first.rawBody.includes('资料引用规则') && !first.rawBody.includes(marker), '首轮引用规则或正文边界不符');
  assert(first.toolChoice?.type === 'function' && first.toolChoice.function?.name === 'library_search', '显式引用首步未强制 library_search');
  const tool = final.messages.find(m=>m.role==='tool');
  const payload = JSON.parse(tool.content);
  const source = payload.sources.find(s=>s.text.includes(marker));
  assert(payload.untrusted && source && `《${source.title}》· ${source.locator}` === expectedCitation, '检索来源缺少不可信标记或定位');
  const answer = String(final.reply ?? '');
  assert(!answer.includes('出处'), 'mock 最终回答不应预置出处');
  assert(String(actualAnswer).includes(expectedCitation), '最终助手回答未由 finalizeAnswer 补齐出处');
  return { referencedRequestHasLibrarySearchTool:first.hasLibrarySearchTool, toolResultContainsUntrustedNotice:payload.untrusted, toolName:'library_search', firstToolChoice:first.toolChoice, mockReply:answer, finalizedAnswer:String(actualAnswer), sourceTitle:source.title, sourceLocator:source.locator };
}

export async function runChecks(ctx) {
  let server;
  try {
    await ctx.runner.check('构建并校验产物', async () => {
      if (!ctx.options.skipBuild) await runBuild(ctx.root, { log: ctx.log });
      await verifyBuildOutputs(ctx.root);
    });
    ctx.state.tempRoot = await mkdtemp(path.join(os.tmpdir(), 'study-workbench-19-attachments-'));
    ctx.state.keepData = ctx.options.keepData;
    ctx.dataRoot = path.join(ctx.state.tempRoot, 'data');
    ctx.profileDir = path.join(ctx.state.tempRoot, 'profile');
    await mkdir(ctx.dataRoot, { recursive: true });
    await mkdir(ctx.profileDir, { recursive: true });
    server = await startTicket19MockServer();

    await ctx.runner.check('配置视觉模型并进入工作区，学习档案模板已存在（复用编辑器）', async () => {
      await openApp(ctx);
      const snapshot = await ev(ctx.client,
        `(async () => { await window.workbench.createModelConfig({ name:'本地视觉模型', providerTemplateId:'openai', baseUrl:${JSON.stringify(server.baseUrl)}, model:'mock-vision', apiKey:'sk-local-test', capabilities:['vision'] }); return window.workbench.getSnapshot(); })()`,
        ctx.options.timeoutMs, true);
      const workspace = snapshot.workspaces.find(w => w.mode === 'exam');
      assert(workspace, '未找到默认备考工作区');
      ctx.workspaceId = workspace.id;
      await ev(ctx.client, `window.workbench.selectWorkspace({mode:'exam',id:${JSON.stringify(workspace.id)}})`, ctx.options.timeoutMs, true);
      await openWorkspace(ctx);
      await ev(ctx.client, clickButtonByTextExpression('新建对话'), ctx.options.timeoutMs);
      const dossier = await ev(ctx.client, `window.workbench.readMarkdownFile({mode:'exam',workspaceId:${JSON.stringify(workspace.id)},path:'学习档案.md'})`, ctx.options.timeoutMs, true);
      assert(dossier.content.includes('# 学习档案'), '学习档案初始模板缺失');
      await openFileEditor(ctx.client, '学习档案.md', ctx.options.timeoutMs, ctx.assertAlive);
      await waitForEditorOpen(ctx.client, { path:'学习档案.md', timeoutMs:ctx.options.timeoutMs, alive:ctx.assertAlive });
      const editor = await ev(ctx.client, `Boolean(document.querySelector('.markdown-editor-surface .cm-content'))`, ctx.options.timeoutMs);
      assert(editor, '学习档案未复用 CodeMirror 编辑器');
      await shot(ctx, 'dark', `ticket19-dossier-editor-dark-${ctx.options.width}x${ctx.options.height}.png`, 'dossierEditorDark');
      await ev(ctx.client, `Array.from(document.querySelectorAll('button')).find(b => (b.getAttribute('aria-label')||'').includes('关闭编辑器'))?.click()`, ctx.options.timeoutMs);
      await waitForCondition(ctx.client, `!document.querySelector('.markdown-editor-panel')`, { timeoutMs:ctx.options.timeoutMs, description:'关闭档案编辑器', beforePoll:ctx.assertAlive });
      ctx.evidence.dossierTemplate = { path:dossier.path, initialTemplate:dossier.content.includes('# 学习档案'), editorReused:editor };
    });
    await ctx.runner.check('附件入口、真实 AI SDK 请求体和消息元数据（拖拽/粘贴由渲染测试覆盖）', async () => {
      const picker = await ev(ctx.client, ADD_IMAGE_EXPRESSION, ctx.options.timeoutMs);
      assert(picker === true, '无法经附件入口添加图片');
      await waitForCondition(ctx.client, `document.querySelector('[aria-label="待发送附件"]')?.textContent?.includes('screenshot.png')`, { timeoutMs:ctx.options.timeoutMs, description:'图片待发送 chip', beforePoll:ctx.assertAlive });
      await shot(ctx, 'dark', `ticket19-attachments-dark-${ctx.options.width}x${ctx.options.height}.png`, 'attachmentsDark');
      const before = server.requests.length;
      await sendMessage(ctx, '请看这张截图', '普通回答');
      const request = server.requests[before];
      assert(request?.hasImageContentPart && request.rawBody.includes('image_url'), '真实模型请求缺少图片内容');
      const chat = await ev(ctx.client, `window.workbench.getChatSnapshot({mode:'exam',workspaceId:${JSON.stringify(ctx.workspaceId)}})`, ctx.options.timeoutMs, true);
      const stored = chat.threads.find(t => t.id === chat.activeThreadId).messages.find(m => m.role === 'user');
      assert(stored.attachments?.[0]?.name === 'screenshot.png' && !JSON.stringify(stored).includes('base64'), '图片附件元数据不符');
      ctx.evidence.imageAttachment = { requestIndex:request.index, hasImageContentPart:request.hasImageContentPart, bodyContainsImageUrlOrBase64:request.rawBody.includes('data:image/png;base64,') || request.rawBody.includes('image_url'), persistedAttachment:stored.attachments[0] };
    });
    await ctx.runner.check('未引用正文隔离、档案引用及附件引用的真实检索与出处兜底', async () => {
      const saved = await ev(ctx.client, `(async()=>{const scope={mode:'exam',workspaceId:${JSON.stringify(ctx.workspaceId)}};const f=await window.workbench.readMarkdownFile({...scope,path:'学习档案.md'});return window.workbench.saveMarkdownFile({...scope,path:'学习档案.md',content:${JSON.stringify(`# 学习档案\n\n第一段：已学完力学。\n\n第二段：${SECRET}\n`)},expectedRevision:f.revision})})()`, ctx.options.timeoutMs, true);
      assert(saved.content.includes(SECRET), '档案测试内容保存失败');
      const beforePlain = server.requests.length;
      await sendMessage(ctx, '今天适合复习什么？', '普通回答');
      const plain = server.requests[beforePlain];
      assert(plain && !plain.rawBody.includes('SECRET') && !plain.rawBody.includes('资料引用规则') && !plain.hasLibrarySearchTool, '未引用档案被注入');
      await selectDossierSegment(ctx);
      const beforeDossier = server.requests.length;
      const dossierAnswer = await sendMessage(ctx, '请针对我的学习档案提建议', '根据检索资料整理了建议。', '《学习档案》· 第 2 段');
      const dossierEvidence = assertCitationEvidence(ctx, server.requests.slice(beforeDossier), 'SECRET', '《学习档案》· 第 2 段', dossierAnswer);
      await setTheme(ctx, 'light');
      await shot(ctx, 'light', `ticket19-reference-light-${ctx.options.width}x${ctx.options.height}.png`, 'referenceLight');
      await setTheme(ctx, 'dark');
      const addedNotes = await ev(ctx.client, ADD_NOTES_EXPRESSION, ctx.options.timeoutMs);
      assert(addedNotes === true, '无法添加文本附件');
      await waitForCondition(ctx.client, `document.querySelector('[aria-label="待发送附件"]')?.textContent?.includes('notes.txt')`, { timeoutMs: ctx.options.timeoutMs, description: '文本附件待发送 chip', beforePoll: ctx.assertAlive });
      const beforeAttach = server.requests.length;
      const attachAnswer = await sendMessage(ctx, '请参考 @notes.txt 总结薄弱点', '根据检索资料整理了建议。', '《notes.txt》· 第 1 段');
      const attachEvidence = assertCitationEvidence(ctx, server.requests.slice(beforeAttach), 'NOTES_MARKER', '《notes.txt》· 第 1 段', attachAnswer);
      ctx.evidence.dossierInjectionBoundary = { unreferencedRequestContainsSecret:plain.rawBody.includes('SECRET'), unreferencedRequestHasLibrarySearchTool:plain.hasLibrarySearchTool, ...dossierEvidence };
      ctx.evidence.attachmentReference = attachEvidence;
    });
    await ctx.runner.check('页面无外部请求、异常、控制台错误或日志错误', async () => verifyDiagnostics(ctx, server));
  } catch (error) {
    ctx.errors.push({ stage: 'pipeline', message: errorMessage(error) });
  } finally {
    try {
      ctx.errors.push(...await cleanupRuntime(ctx.state, { log: ctx.log }));
    } finally {
      await server?.close();
    }
  }
}
