import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const DEV_PORT = 5173;
const DEV_ORIGIN = `http://localhost:${DEV_PORT}`;
const DEV_WS_ORIGIN = `ws://localhost:${DEV_PORT}`;

/**
 * Vite 开发服务器与 React Refresh 会向 index.html 注入内联脚本，并通过 WebSocket 热更新。
 * 生产构建仍保留 index.html 中严格的 CSP（`script-src 'self'`、`connect-src 'self'`），
 * 只在开发服务阶段放行内联脚本与本地开发地址，避免开发页面被 CSP 拦截。
 */
function devCspPlugin(): Plugin {
  return {
    name: 'dev-csp-relaxation',
    apply: 'serve',
    transformIndexHtml(html) {
      return html
        .replace("script-src 'self';", "script-src 'self' 'unsafe-inline';")
        .replace("connect-src 'self'", `connect-src 'self' ${DEV_WS_ORIGIN} ${DEV_ORIGIN}`);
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
    port: DEV_PORT,
    strictPort: true
  }
});
