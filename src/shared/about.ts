import packageJson from '../../package.json';

/** 产品名与版本以 package.json 为单一来源，避免关于区与发布元数据漂移。 */
export const PRODUCT_NAME = packageJson.productName;
export const APP_VERSION = packageJson.version;

export interface OpenSourceNotice {
  name: string;
  license: string;
  description: string;
}

export const OPEN_SOURCE_NOTICES: readonly OpenSourceNotice[] = [
  { name: 'Electron', license: 'MIT', description: '跨平台桌面应用运行时' },
  { name: 'React', license: 'MIT', description: '界面渲染库' },
  { name: 'React DOM', license: 'MIT', description: '界面 DOM 渲染绑定' },
  { name: '@napi-rs/keyring', license: 'MIT', description: 'Windows 凭据管理器绑定' },
  { name: 'Vite', license: 'MIT', description: '前端构建工具' },
  { name: 'esbuild', license: 'MIT', description: '主进程与 preload 打包器' },
  { name: '@vitejs/plugin-react', license: 'MIT', description: 'Vite React 插件' },
  { name: 'TypeScript', license: 'Apache-2.0', description: '类型系统与编译器' },
  { name: 'Vitest', license: 'MIT', description: '单元测试框架' },
  { name: '@testing-library/react', license: 'MIT', description: 'React 测试工具' },
  { name: '@testing-library/user-event', license: 'MIT', description: '用户交互测试工具' },
  { name: 'jsdom', license: 'MIT', description: '渲染层测试 DOM 环境' }
];
