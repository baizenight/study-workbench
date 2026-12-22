import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  APP_TITLE,
  createWindowOptions,
  isAllowedNavigation,
  WINDOW_BACKGROUND_BY_THEME
} from '../../src/main/window-options';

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

  it('窗口首帧底色跟随持久化主题，默认暗色', () => {
    expect(createWindowOptions(PRELOAD_PATH, false).backgroundColor).toBe(WINDOW_BACKGROUND_BY_THEME.dark);
    expect(createWindowOptions(PRELOAD_PATH, false, 'light').backgroundColor).toBe(WINDOW_BACKGROUND_BY_THEME.light);
    expect(WINDOW_BACKGROUND_BY_THEME.dark).not.toBe(WINDOW_BACKGROUND_BY_THEME.light);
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

  it('路径拼接时 preload 位于主进程入口上一级的 preload 目录', () => {
    const mainEntry = path.join('dist-electron', 'main', 'main.js');
    const resolved = path.join(path.dirname(mainEntry), '../preload/preload.js');
    expect(path.normalize(resolved)).toBe(path.join('dist-electron', 'preload', 'preload.js'));
  });
});
