import { describe, expect, it } from 'vitest';
// @ts-expect-error - 无类型声明的验证脚本模块
import { evaluateElectronExit } from '../../scripts/lib/explicit-retrieval-verify/evidence.mjs';
// @ts-expect-error - 无类型声明的验证脚本模块
import { buildEvidence } from '../../scripts/lib/explicit-retrieval-verify/report.mjs';
// @ts-expect-error - 无类型声明的验证脚本模块
import { EXPECTED_LIBRARY_SOURCES, assertExpectedLibrarySources } from '../../scripts/lib/explicit-retrieval-verify/scenarios/library.mjs';

const EXPECTED_SOURCES = [
  { title: '物理课件', locator: '第 2 页幻灯片' },
  { title: '物理课件', locator: '第 3 页幻灯片' },
  { title: '课堂笔记', locator: '第 2 段' }
];

function baseParts(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ok: false,
    generatedAt: '2026-12-24T00:00:00.000Z',
    durationMs: 12,
    command: 'node scripts/verify-explicit-retrieval-ui.mjs --skip-build --timeout 20000',
    viewport: { width: 1512, height: 982, devicePixelRatio: 1 },
    workspace: { id: 'ws', name: '显式引用检索验收' },
    fixtures: [],
    scenarios: {},
    mockModel: { requestCount: 0, requests: [] },
    network: { requestCount: 0, requests: [], externalRequests: [] },
    diagnostics: {
      exceptions: [],
      consoleErrors: [],
      logErrors: [],
      dialogs: [],
      errors: []
    },
    screenshots: [],
    checks: [{ name: 'check', ok: true }],
    ...overrides
  };
}

describe('ticket 15 P1-2 验证行为断言', () => {
  it('显式查库场景固定断言三条来源的标题、定位与顺序', () => {
    expect(EXPECTED_LIBRARY_SOURCES).toEqual(EXPECTED_SOURCES);
    expect(() => assertExpectedLibrarySources(EXPECTED_SOURCES)).not.toThrow();
  });

  it.each([
    ['缺少来源', EXPECTED_SOURCES.slice(0, 2), /来源数量/],
    ['顺序错误', [EXPECTED_SOURCES[1], EXPECTED_SOURCES[0], EXPECTED_SOURCES[2]], /第 1 条来源/],
    [
      '标题错误',
      [{ ...EXPECTED_SOURCES[0], title: '物理试卷' }, EXPECTED_SOURCES[1], EXPECTED_SOURCES[2]],
      /第 1 条来源/
    ],
    [
      '定位错误',
      [EXPECTED_SOURCES[0], { ...EXPECTED_SOURCES[1], locator: '第 1 页幻灯片' }, EXPECTED_SOURCES[2]],
      /第 2 条来源/
    ],
    ['非数组', null, /sources 应为数组/]
  ])('显式查库断言拒绝不符合预期的来源：%s', (_label, sources, pattern) => {
    expect(() => assertExpectedLibrarySources(sources)).toThrowError(pattern);
  });

  it('Electron 退出判定仅在 exited 且 code=0/signal=null 时通过', () => {
    expect(
      evaluateElectronExit({ exited: true, exitInfo: { code: 0, signal: null }, error: null })
    ).toEqual({ ok: true, code: 0, signal: null });
    expect(evaluateElectronExit(null)).toMatchObject({
      ok: false,
      code: null,
      signal: null
    });
    expect(evaluateElectronExit({ exited: false, exitInfo: null })).toMatchObject({
      ok: false,
      error: expect.stringContaining('仍存活')
    });
    expect(
      evaluateElectronExit({ exited: true, exitInfo: { code: 1, signal: null }, error: null })
    ).toMatchObject({ ok: false, code: 1, error: expect.stringContaining('非正常退出') });
    expect(
      evaluateElectronExit({ exited: true, exitInfo: { code: null, signal: 'SIGTERM' }, error: null })
    ).toMatchObject({ ok: false, signal: 'SIGTERM', error: expect.stringContaining('SIGTERM') });
    expect(
      evaluateElectronExit({ exited: true, exitInfo: { code: 0, signal: null }, error: 'spawn 失败' })
    ).toMatchObject({ ok: false, error: expect.stringContaining('Electron 运行异常') });
  });

  it('证据记录 electronExitCode（默认 null、保留 0）并保持既有顶层结构', () => {
    const withoutCode = buildEvidence(baseParts());
    expect(withoutCode).toMatchObject({
      ok: true,
      electronExitCode: null,
      workspace: { id: 'ws' },
      checks: [{ name: 'check', ok: true }]
    });
    expect(Object.keys(withoutCode)).toEqual(
      expect.arrayContaining([
        'ok',
        'generatedAt',
        'durationMs',
        'script',
        'command',
        'viewport',
        'workspace',
        'fixtures',
        'scenarios',
        'mockModel',
        'network',
        'diagnostics',
        'screenshots',
        'checks',
        'electronExitCode'
      ])
    );

    const withZero = buildEvidence(baseParts({ electronExitCode: 0 }));
    expect(withZero).toMatchObject({ ok: true, electronExitCode: 0 });

    const failed = buildEvidence(
      baseParts({
        electronExitCode: 1,
        diagnostics: {
          exceptions: [],
          consoleErrors: [],
          logErrors: [],
          dialogs: [],
          errors: ['Electron 非正常退出（code=1，signal=null）']
        }
      })
    );
    expect(failed).toMatchObject({ ok: false, electronExitCode: 1 });
  });
});
