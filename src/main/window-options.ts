import type { Theme } from '../shared/domain';

export const APP_TITLE = '香香软软小南梁专属可爱学习大集吧';

/** 与 src/renderer/styles/tokens.css 中暗色/亮色主题的 --color-bg 保持一致。 */
export const WINDOW_BACKGROUND_BY_THEME: Record<Theme, string> = {
  dark: '#111318',
  light: '#f6f5f2'
};

export interface WindowOptions {
  width: number;
  height: number;
  minWidth: number;
  minHeight: number;
  backgroundColor: string;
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
  };
}

export function createWindowOptions(preloadPath: string, isDev: boolean, theme: Theme = 'dark'): WindowOptions {
  return {
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: WINDOW_BACKGROUND_BY_THEME[theme],
    title: APP_TITLE,
    autoHideMenuBar: true,
    show: true,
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
      devTools: isDev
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
