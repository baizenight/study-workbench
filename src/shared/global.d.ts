import type { WindowControlsApi, WorkbenchApi } from './contract';

declare global {
  interface Window {
    workbench: WorkbenchApi;
    windowControls: WindowControlsApi;
  }
}

export {};
