import type { Theme } from '../shared/domain';
import { formatThemeArgument } from '../shared/theme-bootstrap';

export const APP_TITLE = '香香软软小南梁专属可爱学习大集吧';

/** 与 src/renderer/styles/tokens.css 中暗色/亮色主题的 --color-bg 保持一致。 */
export const WINDOW_BACKGROUND_BY_THEME: Record<Theme, string> = {
  dark: '#17151f',
  light: '#f3f0e8'
};

export interface WindowOptions {
  width: number;
  height: number;
  minWidth: number;
  minHeight: number;
  frame: boolean;
  transparent: boolean;
  backgroundColor: string;
  roundedCorners: boolean;
  hasShadow: boolean;
  thickFrame: boolean;
  resizable: boolean;
  minimizable: boolean;
  maximizable: boolean;
  fullscreenable: boolean;
  closable: boolean;
  movable: boolean;
  title: string;
  autoHideMenuBar: boolean;
  show: boolean;
  webPreferences: {
    preload: string;
    contextIsolation: boolean;
    nodeIntegration: boolean;
    sandbox: boolean;
    webSecurity: boolean;
    allowRunningInsecureContent: boolean;
    webviewTag: boolean;
    nodeIntegrationInWorker: boolean;
    nodeIntegrationInSubFrames: boolean;
    devTools: boolean;
    backgroundThrottling: boolean;
    additionalArguments: string[];
  };
}

export function createWindowOptions(preloadPath: string, isDev: boolean, theme: Theme = 'dark'): WindowOptions {
  return {
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    frame: false,
    transparent: false,
    backgroundColor: WINDOW_BACKGROUND_BY_THEME[theme],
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
    show: false,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      devTools: isDev,
      // 关闭后台节流：窗口最小化或被遮挡时计时器仍按真实时间推进，恢复后状态一致。
      backgroundThrottling: false,
      additionalArguments: [formatThemeArgument(theme)]
    }
  };
}

export interface NavigationPolicy {
  devServerUrl?: string;
  productionIndexUrl?: string;
}

export function isAllowedNavigation(targetUrl: string, policy: NavigationPolicy): boolean {
  let target: URL;
  try {
    target = new URL(targetUrl);
  } catch {
    return false;
  }

  if (policy.devServerUrl) {
    try {
      const devServer = new URL(policy.devServerUrl);
      return target.protocol === devServer.protocol && target.host === devServer.host;
    } catch {
      return false;
    }
  }

  if (policy.productionIndexUrl) {
    try {
      const allowedIndex = new URL(policy.productionIndexUrl);
      target.hash = '';
      allowedIndex.hash = '';
      return target.href === allowedIndex.href;
    } catch {
      return false;
    }
  }

  return false;
}
