import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  APP_TITLE,
  createWindowOptions,
  isAllowedNavigation,
  isAllowedSubframeNavigation,
  WINDOW_BACKGROUND_BY_THEME
} from '../../src/main/window-options';
import {
  formatThemeArgument,
  parseThemeArgument,
  THEME_ARGUMENT_PREFIX
} from '../../src/shared/theme-bootstrap';

const PRELOAD_PATH = 'C:\\app\\dist-electron\\preload\\preload.js';

describe('Electron 窗口安全配置', () => {
  it('启用上下文隔离与 sandbox，关闭渲染进程 Node 集成', () => {
    const options = createWindowOptions(PRELOAD_PATH, false);

    expect(options.title).toBe(APP_TITLE);
    expect(options.width).toBeGreaterThanOrEqual(1200);
    expect(options.minWidth).toBeGreaterThanOrEqual(960);
    expect(options.minHeight).toBeGreaterThanOrEqual(640);
    expect(options.webPreferences).toMatchObject({
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      devTools: false,
      backgroundThrottling: false
    });
  });

  it('关闭后台节流，最小化或后台时计时器继续运行', () => {
    expect(createWindowOptions(PRELOAD_PATH, false).webPreferences.backgroundThrottling).toBe(false);
    expect(createWindowOptions(PRELOAD_PATH, true).webPreferences.backgroundThrottling).toBe(false);
  });

  it('仅在开发模式开启 DevTools', () => {
    expect(createWindowOptions(PRELOAD_PATH, true).webPreferences.devTools).toBe(true);
    expect(createWindowOptions(PRELOAD_PATH, false).webPreferences.devTools).toBe(false);
  });

  it('使用不透明无边框圆角窗口配置，保持缩放/最小化/最大化/全屏/关闭/移动能力', () => {
    const options = createWindowOptions(PRELOAD_PATH, false);

    expect(options).toMatchObject({
      width: 1280,
      height: 820,
      minWidth: 960,
      minHeight: 640,
      frame: false,
      transparent: false,
      backgroundColor: WINDOW_BACKGROUND_BY_THEME.dark,
      roundedCorners: true,
      hasShadow: false,
      thickFrame: true,
      resizable: true,
      minimizable: true,
      maximizable: true,
      fullscreenable: true,
      closable: true,
      movable: true,
      title: APP_TITLE,
      autoHideMenuBar: true,
      show: false
    });
    expect(options).not.toHaveProperty('titleBarStyle');
    expect(options).not.toHaveProperty('titleBarOverlay');
    expect(createWindowOptions(PRELOAD_PATH, false, 'light').backgroundColor).toBe(
      WINDOW_BACKGROUND_BY_THEME.light
    );
    expect(WINDOW_BACKGROUND_BY_THEME.dark).toBeTruthy();
    expect(WINDOW_BACKGROUND_BY_THEME.light).toBeTruthy();
  });

  it('通过 additionalArguments 把持久化主题传给 preload，默认暗色', () => {
    expect(createWindowOptions(PRELOAD_PATH, false).webPreferences.additionalArguments).toEqual([
      '--workbench-theme=dark'
    ]);
    expect(createWindowOptions(PRELOAD_PATH, false, 'light').webPreferences.additionalArguments).toEqual([
      '--workbench-theme=light'
    ]);
    expect(createWindowOptions(PRELOAD_PATH, false, 'dark').webPreferences.additionalArguments).toEqual([
      '--workbench-theme=dark'
    ]);
  });

  it('主题启动参数格式化与解析只认 dark/light', () => {
    expect(THEME_ARGUMENT_PREFIX).toBe('--workbench-theme=');
    expect(formatThemeArgument('dark')).toBe('--workbench-theme=dark');
    expect(formatThemeArgument('light')).toBe('--workbench-theme=light');
    expect(parseThemeArgument(['electron', '--workbench-theme=light'])).toBe('light');
    expect(parseThemeArgument(['--workbench-theme=dark'])).toBe('dark');
    expect(parseThemeArgument(['--workbench-theme=blue'])).toBe('dark');
    expect(parseThemeArgument(['--workbench-theme='])).toBe('dark');
    expect(parseThemeArgument(['--other=light'])).toBe('dark');
    expect(parseThemeArgument([])).toBe('dark');
  });

  it('生产环境只允许导航到本地入口 index.html', () => {
    const productionIndexUrl = 'file:///D:/app/dist/renderer/index.html';
    const policy = { productionIndexUrl };

    expect(isAllowedNavigation('file:///D:/app/dist/renderer/index.html', policy)).toBe(true);
    expect(isAllowedNavigation('file:///D:/app/dist/renderer/index.html#/workspace', policy)).toBe(true);
    expect(isAllowedNavigation('file:///C:/Windows/win.ini', policy)).toBe(false);
    expect(isAllowedNavigation('https://example.com/', policy)).toBe(false);
    expect(isAllowedNavigation('javascript:alert(1)', policy)).toBe(false);
    expect(isAllowedNavigation('not a url', policy)).toBe(false);
  });

  it('开发环境只允许与 Vite 开发服务器同源', () => {
    const policy = { devServerUrl: 'http://localhost:5173' };

    expect(isAllowedNavigation('http://localhost:5173/', policy)).toBe(true);
    expect(isAllowedNavigation('http://localhost:5173/#/workspace', policy)).toBe(true);
    expect(isAllowedNavigation('http://localhost:5174/', policy)).toBe(false);
    expect(isAllowedNavigation('https://localhost:5173.evil.example/', policy)).toBe(false);
    expect(isAllowedNavigation('file:///D:/app/index.html', policy)).toBe(false);
  });

  it('没有配置任何允许地址时拒绝导航', () => {
    expect(isAllowedNavigation('http://localhost:5173/', {})).toBe(false);
  });

  it('PDF 子帧仅放行应用页直接创建的同源 blob:，拒绝外部地址、本地 file 与沙箱内嵌帧', () => {
    const appUrl = 'file:///D:/app/dist/renderer/index.html';
    const policy = { productionIndexUrl: appUrl };
    const appPage = `${appUrl}#/workspace`;
    const pdfBlob = 'blob:file:///123e4567-e89b-12d3-a456-426614174000';

    expect(isAllowedSubframeNavigation('about:blank', appPage, policy)).toBe(true);
    expect(isAllowedSubframeNavigation('about:srcdoc', appPage, policy)).toBe(true);
    expect(isAllowedSubframeNavigation(pdfBlob, appPage, policy)).toBe(true);
    expect(isAllowedSubframeNavigation('blob:file:///D:/secret.pdf', appPage, policy)).toBe(false);
    expect(isAllowedSubframeNavigation('blob:https://evil.example/123', appPage, policy)).toBe(false);
    expect(isAllowedSubframeNavigation('file:///C:/Windows/win.ini', appPage, policy)).toBe(false);
    expect(isAllowedSubframeNavigation('https://example.com/', appPage, policy)).toBe(false);
    expect(isAllowedSubframeNavigation('data:text/html,<script></script>', appPage, policy)).toBe(false);
    expect(isAllowedSubframeNavigation(pdfBlob, 'about:srcdoc', policy)).toBe(false);
    expect(isAllowedSubframeNavigation(pdfBlob, 'file:///C:/Windows/win.ini', policy)).toBe(false);
    expect(isAllowedSubframeNavigation(pdfBlob, null, policy)).toBe(false);

    const devPolicy = { devServerUrl: 'http://localhost:5173' };
    const devPage = 'http://localhost:5173/#/workspace';
    expect(isAllowedSubframeNavigation('blob:http://localhost:5173/uuid', devPage, devPolicy)).toBe(true);
    expect(isAllowedSubframeNavigation('blob:http://localhost:5174/uuid', devPage, devPolicy)).toBe(false);
    expect(isAllowedSubframeNavigation('blob:https://localhost:5173.evil.example/uuid', devPage, devPolicy)).toBe(false);
  });

  it('路径拼接时 preload 位于主进程入口上一级的 preload 目录', () => {
    const mainEntry = path.join('dist-electron', 'main', 'main.js');
    const resolved = path.join(path.dirname(mainEntry), '../preload/preload.js');
    expect(path.normalize(resolved)).toBe(path.join('dist-electron', 'preload', 'preload.js'));
  });
});
