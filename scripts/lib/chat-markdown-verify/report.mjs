// chat-markdown-verify 证据默认值与人类可读摘要。
import { formatCheckList, formatDurationMs } from '../verify-summary.mjs';
import {
  COMMAND_TEXT,
  FIXTURE,
  FIXTURE_NAME,
  FIXTURE_THREAD_ID,
  SCRIPT_RELATIVE_PATH,
  THEMES
} from './fixture.mjs';
import { toRepoRelativePosixPath } from './helpers.mjs';

export function createEmptyThemeReport(theme, width, height) {
  return {
    theme,
    datasetTheme: null,
    viewport: { innerWidth: width, innerHeight: height, devicePixelRatio: 1 },
    hash: null,
    scroll: {
      scrollTop: null,
      scrollHeight: null,
      clientHeight: null,
      scrollWidth: null,
      clientWidth: null,
      maxScrollTop: null,
      messagesRect: null
    },
    screenshot: null,
    layout: {
      rects: {},
      rightPanelVisible: false,
      toggleExpanded: null,
      toggleAriaLabel: null,
      toolButtons: [],
      sidebarThreads: [],
      sidebarThreadTitles: [],
      bodyScroll: { scrollWidth: 0, clientWidth: 0, scrollHeight: 0, clientHeight: 0 },
      docScroll: { scrollWidth: 0, clientWidth: 0, scrollHeight: 0, clientHeight: 0 },
      overflowX: null,
      overflowY: null,
      composerOverflowX: null,
      rightPanelOverflowX: null,
      messagesOverflowX: null,
      composerScrollWidth: null,
      composerClientWidth: null,
      rightPanelScrollWidth: null,
      rightPanelClientWidth: null
    },
    markdown: {
      h1Text: '',
      threadTitle: '',
      heading: '',
      headingTag: null,
      headingCount: 0,
      headings: [],
      counts: { ul: 0, ol: 0, table: 0, pre: 0, code: 0, blockquote: 0, headings: 0 },
      preLanguages: [],
      math: [],
      mathCount: 0,
      roleMathCount: 0,
      totalKatex: 0,
      katexDisplayCount: 0,
      fallbackCount: 0,
      hasDollarText: null,
      rawLatexVisible: null,
      dangerousCount: null,
      dangerousTags: [],
      styledElementCount: 0,
      katexStyledElementCount: 0,
      nonKatexStyledCount: null,
      unsafeStyleCount: null,
      onlyKatexInlineStyles: null
    },
    fonts: {
      status: null,
      ready: false,
      checkMain: false,
      checkSize1: false,
      katexFaceCount: 0,
      katexLoadedCount: 0,
      katexLoadedFamilies: [],
      katexFaces: []
    },
    network: {
      requestCount: 0,
      requests: [],
      externalRequests: [],
      resourceCount: 0,
      externalResources: []
    }
  };
}

export function createEvidenceDocument({ options, markdownSha256 }) {
  return {
    ok: false,
    generatedAt: new Date().toISOString(),
    durationMs: 0,
    script: SCRIPT_RELATIVE_PATH,
    command: COMMAND_TEXT,
    viewport: { width: options.width, height: options.height, devicePixelRatio: 1 },
    fixture: {
      name: FIXTURE_NAME,
      workspaceId: null,
      threadId: FIXTURE_THREAD_ID,
      assistantChars: FIXTURE.length,
      markdownSha256
    },
    dark: createEmptyThemeReport('dark', options.width, options.height),
    light: createEmptyThemeReport('light', options.width, options.height),
    network: { requestCount: 0, requests: [], externalRequests: [] },
    diagnostics: { exceptions: [], consoleErrors: [], logErrors: [], dialogs: [], errors: [] },
    checks: [],
    screenshots: []
  };
}

function formatThemeLine(theme, report) {
  const label = theme === 'dark' ? '暗色' : '亮色';
  const markdown = report.markdown;
  const fonts = report.fonts;
  const scroll = report.scroll;
  return (
    `${label}（${theme}）：dataset=${report.datasetTheme ?? 'null'}，标题「${markdown.heading || '（无）'}」，` +
    `公式 role=math ${markdown.roleMathCount} / .katex ${markdown.totalKatex} / .katex-display ${markdown.katexDisplayCount} / fallback ${markdown.fallbackCount}，` +
    `字体 ${fonts.status ?? '未知'}（KaTeX_Main ${fonts.katexLoadedFamilies?.includes('KaTeX_Main') ? 'loaded' : '未加载'}），` +
    `scrollTop=${scroll?.scrollTop ?? '—'}/${scroll?.maxScrollTop ?? '—'}，` +
    `危险节点 ${markdown.dangerousCount ?? '—'}，非 KaTeX 内联样式 ${markdown.nonKatexStyledCount ?? '—'}，` +
    `外部请求 ${report.network.externalRequests?.length ?? 0}`
  );
}

export function formatSummary(evidence, { root, outDir, evidencePath }) {
  const lines = [];
  lines.push('超级备考学习系统 · 对话 Markdown + KaTeX 真机验收');
  lines.push(`结论：${evidence.ok ? '通过' : '失败'}`);
  lines.push(`耗时：${formatDurationMs(evidence.durationMs)}`);
  lines.push(
    `视口：${evidence.viewport.width}x${evidence.viewport.height} @${evidence.viewport.devicePixelRatio}x`
  );
  lines.push(
    `夹具：${evidence.fixture.name}（工作区 ${evidence.fixture.workspaceId ?? '（未解析）'}，线程 ${evidence.fixture.threadId}，${evidence.fixture.assistantChars} 字符，sha256 ${String(evidence.fixture.markdownSha256).slice(0, 12)}…）`
  );
  lines.push(`证据：${toRepoRelativePosixPath(root, evidencePath)}`);
  lines.push(`截图目录：${toRepoRelativePosixPath(root, outDir)}`);
  lines.push('');
  lines.push(...formatCheckList(evidence.checks));

  lines.push('');
  for (const theme of THEMES) {
    lines.push(formatThemeLine(theme, evidence[theme]));
  }

  lines.push('');
  const screenshots = Array.isArray(evidence.screenshots) ? evidence.screenshots : [];
  lines.push(`截图：${screenshots.length} 张`);
  for (const shot of screenshots) {
    const label = shot.theme === 'dark' ? '暗色' : '亮色';
    lines.push(
      `  - ${label}：${shot.path}（${shot.width}x${shot.height}，${shot.bytes} 字节，sha256 ${String(shot.sha256).slice(0, 12)}…）`
    );
  }

  const network = evidence.network;
  lines.push('');
  lines.push(
    `网络：观测请求 ${network.requestCount} 条（去重 ${network.requests.length} 条），外部请求 ${network.externalRequests.length} 条`
  );
  const diagnostics = evidence.diagnostics;
  lines.push(
    `诊断：异常 ${diagnostics.exceptions.length} / 控制台错误 ${diagnostics.consoleErrors.length} / 日志错误 ${diagnostics.logErrors.length} / 弹窗 ${diagnostics.dialogs.length} / 阶段错误 ${diagnostics.errors.length}`
  );
  for (const item of diagnostics.errors) {
    lines.push(`  - [${item.stage}] ${item.message}`);
  }
  return lines.join('\n');
}
