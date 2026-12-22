export const PRODUCT_NAME = '香香软软小南梁专属可爱学习大集吧';
export const APP_VERSION = '0.1.0';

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
  { name: 'TypeScript', license: 'Apache-2.0', description: '类型系统与编译器' },
  { name: 'Vitest', license: 'MIT', description: '单元测试框架' }
];
