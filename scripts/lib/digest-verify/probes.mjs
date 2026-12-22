// 页面安全探针与 CDP 求值读取器：记录网络 API、弹窗、错误与剪贴板。
import { evaluate } from '../electron-harness.mjs';

// 在页面任何业务脚本之前注入的安全探针：记录网络 API 调用、未捕获错误与弹窗。
export const PROBE_SCRIPT = `(() => {
  const probe = { networkCalls: [], errors: [] };
  window.__digestProbe = probe;
  const record = (kind, detail) => {
    try { probe.networkCalls.push({ kind, detail: String(detail === undefined || detail === null ? '' : detail) }); } catch (_) {}
  };
  try {
    if (typeof window.fetch === 'function') {
      const originalFetch = window.fetch.bind(window);
      window.fetch = function (input, init) {
        const target = input && typeof input === 'object' && 'url' in input ? input.url : input;
        record('fetch', target);
        return originalFetch(input, init);
      };
    }
  } catch (_) {}
  try {
    if (typeof window.XMLHttpRequest === 'function') {
      const originalOpen = window.XMLHttpRequest.prototype.open;
      window.XMLHttpRequest.prototype.open = function (method, url) {
        record('xhr', url);
        return originalOpen.apply(this, arguments);
      };
    }
  } catch (_) {}
  try {
    if (typeof window.WebSocket === 'function') {
      const OriginalWebSocket = window.WebSocket;
      const WrappedWebSocket = function (url, protocols) {
        record('websocket', url);
        return protocols === undefined ? new OriginalWebSocket(url) : new OriginalWebSocket(url, protocols);
      };
      WrappedWebSocket.prototype = OriginalWebSocket.prototype;
      Object.assign(WrappedWebSocket, OriginalWebSocket);
      window.WebSocket = WrappedWebSocket;
    }
  } catch (_) {}
  try {
    if (typeof window.EventSource === 'function') {
      const OriginalEventSource = window.EventSource;
      const WrappedEventSource = function (url, config) {
        record('eventsource', url);
        return config === undefined ? new OriginalEventSource(url) : new OriginalEventSource(url, config);
      };
      WrappedEventSource.prototype = OriginalEventSource.prototype;
      Object.assign(WrappedEventSource, OriginalEventSource);
      window.EventSource = WrappedEventSource;
    }
  } catch (_) {}
  try {
    if (navigator && typeof navigator.sendBeacon === 'function') {
      const originalBeacon = navigator.sendBeacon.bind(navigator);
      navigator.sendBeacon = function (url, data) {
        record('sendBeacon', url);
        return originalBeacon(url, data);
      };
    }
  } catch (_) {}
  try {
    const originalWindowOpen = typeof window.open === 'function' ? window.open.bind(window) : null;
    window.open = function (url) {
      record('window.open', url);
      return originalWindowOpen ? originalWindowOpen.apply(window, arguments) : null;
    };
  } catch (_) {}
  window.addEventListener('error', (event) => {
    try { probe.errors.push(String((event && (event.message || event.error)) || 'error')); } catch (_) {}
  });
  window.addEventListener('unhandledrejection', (event) => {
    try { probe.errors.push(String((event && event.reason) || 'unhandledrejection')); } catch (_) {}
  });
})();`;

export async function readXssMarkers(client, timeoutMs) {
  return evaluate(
    client,
    `(() => {
      const value = window.__digestXss;
      if (value === undefined || value === null) return null;
      if (Array.isArray(value)) return value.slice(0, 10);
      return Boolean(value);
    })()`,
    { awaitPromise: false, returnByValue: true, timeoutMs }
  );
}

export async function readProbeState(client, timeoutMs) {
  return evaluate(
    client,
    `(() => {
      const probe = window.__digestProbe;
      if (!probe) return null;
      return {
        networkCalls: Array.isArray(probe.networkCalls) ? probe.networkCalls.slice(0, 50) : [],
        errors: Array.isArray(probe.errors) ? probe.errors.slice(0, 20) : []
      };
    })()`,
    { awaitPromise: false, returnByValue: true, timeoutMs }
  );
}

export async function readClipboardText(client, timeoutMs) {
  return evaluate(
    client,
    `(async () => {
      try {
        if (!navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
          return { ok: false, unavailable: true, error: 'navigator.clipboard.readText 不可用' };
        }
        const text = await navigator.clipboard.readText();
        return { ok: true, text };
      } catch (error) {
        return { ok: false, unavailable: true, error: error && error.message ? String(error.message) : String(error) };
      }
    })()`,
    { awaitPromise: true, returnByValue: true, timeoutMs: Math.max(3000, Math.min(timeoutMs, 8000)) }
  );
}
