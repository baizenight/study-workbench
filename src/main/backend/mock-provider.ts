import type { ConnectionTestResult } from '../../shared/domain';
import type { ProviderAdapter, ProviderCallConfig } from './provider-adapter';

export interface MockProviderOptions {
  handler?: (config: ProviderCallConfig) => ConnectionTestResult | Promise<ConnectionTestResult>;
  delayMs?: number;
}

/** 端口 1 的本地回环地址表示不可达端点；用负向前瞻避免误伤 11434 等正常端口。 */
const UNREACHABLE_LOOPBACK_PATTERN = /127\.0\.0\.1:1(?!\d)/;

function defaultMockResult(config: ProviderCallConfig): ConnectionTestResult {
  const apiKey = typeof config.apiKey === 'string' ? config.apiKey.trim() : '';
  // 规则 1：显式 invalid-key 或以 -invalid 结尾的 Key → 无效密钥
  if (apiKey === 'invalid-key' || apiKey.endsWith('-invalid')) {
    return { ok: false, code: 'invalid-api-key', message: 'API Key 无效或已过期' };
  }

  const baseUrl = typeof config.baseUrl === 'string' ? config.baseUrl : '';
  // 规则 2：包含 unreachable 或指向 127.0.0.1:1 → 网络不可达
  if (baseUrl.includes('unreachable') || UNREACHABLE_LOOPBACK_PATTERN.test(baseUrl)) {
    return { ok: false, code: 'network', message: '无法连接到服务端点，请检查 Base URL 与网络' };
  }
  // 规则 3：包含 timeout → 超时
  if (baseUrl.includes('timeout')) {
    return { ok: false, code: 'timeout', message: '连接超时，请检查网络或 Base URL' };
  }
  // 规则 4：包含 server-error → 服务端错误
  if (baseUrl.includes('server-error')) {
    return { ok: false, code: 'server-error', message: '服务端错误，请稍后重试' };
  }
  // 规则 5：其余情况一律成功，供测试与 UI 集成测试模拟正常连接
  return { ok: true, message: '连接成功', latencyMs: 8 };
}

/**
 * 内存版模型服务适配器：纯函数、不发起网络请求、不读写文件。
 * 默认行为是确定性规则（见 defaultMockResult），也可通过 handler 完全接管结果。
 */
export function createMockProviderAdapter(options: MockProviderOptions = {}): ProviderAdapter {
  const opts = options ?? {};
  const handler = opts.handler;
  const delayMs =
    typeof opts.delayMs === 'number' && Number.isFinite(opts.delayMs) && opts.delayMs > 0
      ? opts.delayMs
      : 0;

  return {
    async testConnection(config: ProviderCallConfig): Promise<ConnectionTestResult> {
      if (delayMs > 0) {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, delayMs);
        });
      }
      if (handler) {
        // 自定义 handler 的异常原样抛出，方便测试模拟意外失败
        return await handler(config);
      }
      return defaultMockResult(config);
    }
  };
}
