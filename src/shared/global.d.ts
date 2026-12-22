import type { WorkbenchApi } from './contract';

declare global {
  interface Window {
    workbench: WorkbenchApi;
  }
}

export {};
