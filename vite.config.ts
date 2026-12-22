import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Vite 开发服务器与 React Refresh 会向 index.html 注入内联脚本。
 * 生产构建仍保留 index.html 中严格的 `script-src 'self'` CSP，
 * 只在开发服务阶段放宽内联脚本，避免开发页面被 CSP 拦截。
 */
function devCspPlugin(): Plugin {
  return {
    name: 'dev-csp-inline-script',
    apply: 'serve',
    transformIndexHtml(html) {
      return html.replace("script-src 'self';", "script-src 'self' 'unsafe-inline';");
    }
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), devCspPlugin()],
  build: {
    outDir: 'dist/renderer',
    emptyOutDir: true
  },
  server: {
    port: 5173,
    strictPort: true
  }
});
