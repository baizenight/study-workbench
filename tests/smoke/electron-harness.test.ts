import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error 冒烟辅助库是无类型声明的 ESM 脚本，测试运行时直接导入。
import { buildElectronEnv, formatSummary, injectThemeTimelineBeforeNavigation, isAboutBlankTargetUrl, pickAboutBlankPageTarget, releaseGateFile, waitForPageTarget } from '../../scripts/lib/electron-harness.mjs';

interface SentCall {
  method: string;
  params: Record<string, unknown> | undefined;
  options: Record<string, unknown> | undefined;
}

interface FakePageClient {
  calls: SentCall[];
  send: (
    method: string,
    params?: Record<string, unknown>,
    options?: Record<string, unknown>
  ) => Promise<Record<string, unknown>>;
}

function createFakePageClient(failOnMethod: string | null = null): FakePageClient {
  const calls: SentCall[] = [];
  return {
    calls,
    async send(method, params, options) {
      calls.push({ method, params, options });
      if (method === failOnMethod) {
        throw new Error(`CDP ${method} 失败（模拟）`);
      }
      if (method === 'Page.addScriptToEvaluateOnNewDocument') return { identifier: 'script-1' };
      return {};
    }
  };
}

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'study-workbench-smoke-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }))
  );
});

describe('页面级 CDP 首次文档注入', () => {
  it('按顺序启用 Page/Runtime/Log/Network 后注册新文档脚本并返回 identifier', async () => {
    const client = createFakePageClient();

    const result = await injectThemeTimelineBeforeNavigation(client, {
      source: 'window.__workbenchThemeTimeline = [];',
      timeoutMs: 2500
    });

    expect(result).toEqual({ identifier: 'script-1' });
    expect(client.calls.map((call) => call.method)).toEqual([
      'Page.enable',
      'Runtime.enable',
      'Log.enable',
      'Network.enable',
      'Page.addScriptToEvaluateOnNewDocument'
    ]);
    for (const call of client.calls) {
      expect(call.options).toMatchObject({ timeoutMs: 2500 });
    }
    expect(client.calls[4]?.params).toEqual({ source: 'window.__workbenchThemeTimeline = [];' });
  });

  it('脚本源码为空时立即失败且不发送任何 CDP 命令', async () => {
    const client = createFakePageClient();

    await expect(injectThemeTimelineBeforeNavigation(client, { source: '' })).rejects.toThrow(
      '缺少要注入的时间线脚本'
    );
    expect(client.calls).toHaveLength(0);
  });

  it('启用域失败时立即抛错且不注册新文档脚本', async () => {
    const client = createFakePageClient('Runtime.enable');

    await expect(
      injectThemeTimelineBeforeNavigation(client, { source: 'window.__token = "t";' })
    ).rejects.toThrow('Runtime.enable');
    expect(client.calls.map((call) => call.method)).toEqual(['Page.enable', 'Runtime.enable']);
  });

  it('identifier 为数字时规范化为字符串', async () => {
    const client: FakePageClient = {
      calls: [],
      async send(method) {
        if (method === 'Page.addScriptToEvaluateOnNewDocument') return { identifier: 7 };
        return {};
      }
    };

    await expect(
      injectThemeTimelineBeforeNavigation(client, { source: 'window.__token = "t";' })
    ).resolves.toEqual({ identifier: '7' });
  });
});

describe('about:blank 页面 target 选择与等待', () => {
  it('识别空 URL / about:blank，不把业务页面或 devtools 当作门闩内 target', () => {
    expect(isAboutBlankTargetUrl('')).toBe(true);
    expect(isAboutBlankTargetUrl('about:blank')).toBe(true);
    expect(isAboutBlankTargetUrl('about:blank#/home')).toBe(true);
    expect(isAboutBlankTargetUrl('file:///app/dist/renderer/index.html')).toBe(false);
    expect(isAboutBlankTargetUrl('devtools://devtools/bundled/inspector.html')).toBe(false);
    expect(isAboutBlankTargetUrl(null)).toBe(false);
  });

  it('只挑选带 webSocketDebuggerUrl 的 about:blank/空 URL page target', () => {
    const fileTarget = {
      type: 'page',
      url: 'file:///app/dist/renderer/index.html',
      webSocketDebuggerUrl: 'ws://file'
    };
    const devtoolsTarget = {
      type: 'page',
      url: 'devtools://devtools/bundled/inspector.html',
      webSocketDebuggerUrl: 'ws://devtools'
    };
    const emptyUrlTarget = {
      type: 'page',
      url: '',
      webSocketDebuggerUrl: 'ws://empty'
    };
    const aboutBlankTarget = {
      type: 'page',
      url: 'about:blank',
      webSocketDebuggerUrl: 'ws://blank'
    };
    const aboutBlankWithoutWs = { type: 'page', url: 'about:blank' };

    expect(pickAboutBlankPageTarget([devtoolsTarget, fileTarget])).toBeNull();
    expect(
      pickAboutBlankPageTarget([devtoolsTarget, aboutBlankTarget, aboutBlankWithoutWs])
    ).toBe(aboutBlankTarget);
    expect(pickAboutBlankPageTarget([emptyUrlTarget, aboutBlankTarget])).toBe(aboutBlankTarget);
    expect(pickAboutBlankPageTarget([devtoolsTarget, emptyUrlTarget])).toBe(emptyUrlTarget);
    expect(pickAboutBlankPageTarget(null)).toBeNull();
  });

  it('waitForPageTarget 配合 pickAboutBlankPageTarget 会跳过业务页并等来 about:blank target', async () => {
    const responses = [
      [
        {
          type: 'page',
          url: 'file:///app/dist/renderer/index.html',
          webSocketDebuggerUrl: 'ws://file'
        }
      ],
      [
        {
          type: 'page',
          url: 'file:///app/dist/renderer/index.html',
          webSocketDebuggerUrl: 'ws://file'
        },
        { type: 'page', url: 'about:blank', webSocketDebuggerUrl: 'ws://blank' }
      ]
    ];
    let fetchCalls = 0;
    let polls = 0;
    const fakeFetch = async () => {
      const body = responses[Math.min(fetchCalls, responses.length - 1)];
      fetchCalls += 1;
      return {
        ok: true,
        status: 200,
        async json() {
          return body;
        }
      };
    };

    const target = await waitForPageTarget({
      port: 9222,
      timeoutMs: 1000,
      intervalMs: 1,
      fetchImpl: fakeFetch,
      pickTarget: pickAboutBlankPageTarget,
      onPoll: () => {
        polls += 1;
      }
    });

    expect(target?.url).toBe('about:blank');
    expect(target?.webSocketDebuggerUrl).toBe('ws://blank');
    expect(fetchCalls).toBe(2);
    expect(polls).toBeGreaterThanOrEqual(2);
  });
});

describe('启动门闩释放', () => {
  it('幂等写入释放文件：首次写盘，第二次不覆盖且返回 true', async () => {
    const dir = await makeTempDir();
    const gatePath = path.join(dir, 'light-restart-start.gate');
    const state: { released: boolean } = { released: false };
    const logs: string[] = [];

    await expect(
      releaseGateFile(gatePath, state, { reason: '首次文档已注入', log: (line: string) => logs.push(line) })
    ).resolves.toBe(true);
    expect(state.released).toBe(true);
    expect(await readFile(gatePath, 'utf8')).toBe('release\n');
    expect(logs.some((line) => line.includes('首次文档已注入'))).toBe(true);

    await writeFile(gatePath, 'keep\n', 'utf8');
    await expect(releaseGateFile(gatePath, state, { reason: '重复调用' })).resolves.toBe(true);
    expect(await readFile(gatePath, 'utf8')).toBe('keep\n');
  });

  it('写入失败时返回 false 并记录中文警告，不抛错', async () => {
    const dir = await makeTempDir();
    const gatePath = path.join(dir, 'missing-subdir', 'gate');
    const logs: string[] = [];

    await expect(
      releaseGateFile(gatePath, { released: false }, { log: (line: string) => logs.push(line) })
    ).resolves.toBe(false);
    expect(logs.some((line) => line.includes('写入启动门闩失败') && line.includes(gatePath))).toBe(
      true
    );
  });
});

describe('buildElectronEnv 启动门闩注入', () => {
  it('普通启动不会残留继承的 STUDY_WORKBENCH_SMOKE_START_GATE', () => {
    const baseEnv = {
      Path: 'C:/Windows',
      STUDY_WORKBENCH_SMOKE_START_GATE: 'stale.gate',
      study_workbench_smoke_start_gate: 'stale-lower.gate',
      ELECTRON_RENDERER_URL: 'http://localhost:5173',
      ELECTRON_RUN_AS_NODE: '1'
    };

    const env = buildElectronEnv(baseEnv, { dataDir: 'C:/temp/data' });

    expect(env.STUDY_WORKBENCH_DATA_DIR).toBe('C:/temp/data');
    expect(
      Object.keys(env).some((key) => key.toUpperCase() === 'STUDY_WORKBENCH_SMOKE_START_GATE')
    ).toBe(false);
    expect(env.ELECTRON_RENDERER_URL).toBeUndefined();
    expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined();
    expect(baseEnv.STUDY_WORKBENCH_SMOKE_START_GATE).toBe('stale.gate');
  });

  it('显式 extraEnv 可注入亮色重启门闩且不破坏其它环境变量', () => {
    const baseEnv = {
      Path: 'C:/Windows',
      STUDY_WORKBENCH_SMOKE_START_GATE: 'stale.gate'
    };

    const env = buildElectronEnv(baseEnv, {
      dataDir: 'C:/temp/data',
      extraEnv: { STUDY_WORKBENCH_SMOKE_START_GATE: 'C:/temp/light-restart-start.gate' }
    });

    expect(env.STUDY_WORKBENCH_SMOKE_START_GATE).toBe('C:/temp/light-restart-start.gate');
    expect(env.STUDY_WORKBENCH_DATA_DIR).toBe('C:/temp/data');
    expect(env.Path).toBe('C:/Windows');
  });
});

describe('formatSummary 亮色重启结果展示', () => {
  it('页面级 CDP 首次文档注入成功时如实显示注入方式', () => {
    const summary = formatSummary({
      ok: true,
      durationMs: 1200,
      checks: [],
      screenshots: [],
      warnings: [],
      diagnostics: { errors: [], ignored: [] },
      themeStartup: {
        reloadNoFlash: { checked: true, observedTimeline: ['light'] },
        restartStartup: {
          checked: true,
          method: 'page-cdp-before-navigation',
          firstFrameInjected: true,
          observedTimeline: ['light'],
          reason: null
        }
      }
    });

    expect(summary).toContain('首次文档脚本前注入（自动验证启动首帧');
    expect(summary).toContain('method=page-cdp-before-navigation');
    expect(summary).not.toContain('waitingForDebugger');
    expect(summary).not.toContain('重载回退');
  });

  it('回退到 Page.reload 时明确标注需人工确认', () => {
    const summary = formatSummary({
      ok: true,
      durationMs: 1200,
      checks: [],
      screenshots: [],
      warnings: ['首帧需人工确认'],
      diagnostics: { errors: [], ignored: [] },
      themeStartup: {
        reloadNoFlash: { checked: true, observedTimeline: ['light'] },
        restartStartup: {
          checked: true,
          method: 'reload-fallback',
          firstFrameInjected: false,
          observedTimeline: ['light'],
          reason: '模拟失败'
        }
      }
    });

    expect(summary).toContain('重载回退（启动首帧需人工确认，method=reload-fallback）');
    expect(summary).toContain('回退原因：模拟失败');
  });
});
