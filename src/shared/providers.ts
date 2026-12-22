export type ProviderProtocol = 'openai-compatible' | 'anthropic-messages';

export type ProviderTemplateId =
  | 'openai'
  | 'deepseek'
  | 'qwen'
  | 'moonshot'
  | 'zhipu'
  | 'siliconflow'
  | 'openrouter'
  | 'gemini'
  | 'anthropic'
  | 'ollama'
  | 'custom';

export interface ProviderTemplate {
  id: ProviderTemplateId;
  label: string;
  description: string;
  protocol: ProviderProtocol;
  defaultBaseUrl: string;
  suggestedModels: readonly string[];
  requiresApiKey: boolean;
}

export const MAX_MODEL_CONFIG_NAME_LENGTH = 60;
export const MAX_MODEL_NAME_LENGTH = 120;
export const MAX_BASE_URL_LENGTH = 2048;
export const MAX_API_KEY_LENGTH = 4096;

export const PROVIDER_TEMPLATES: readonly ProviderTemplate[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    description: 'OpenAI 官方 API',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'https://api.openai.com/v1',
    suggestedModels: ['gpt-4o-mini', 'gpt-4.1-mini'],
    requiresApiKey: true
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    description: 'DeepSeek 官方 API（OpenAI 兼容）',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    suggestedModels: ['deepseek-chat'],
    requiresApiKey: true
  },
  {
    id: 'qwen',
    label: '通义千问（阿里云百炼）',
    description: '阿里云百炼兼容模式端点',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    suggestedModels: ['qwen-plus', 'qwen-turbo'],
    requiresApiKey: true
  },
  {
    id: 'moonshot',
    label: 'Kimi（月之暗面）',
    description: 'Moonshot 开放平台（OpenAI 兼容）',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'https://api.moonshot.cn/v1',
    suggestedModels: ['moonshot-v1-8k'],
    requiresApiKey: true
  },
  {
    id: 'zhipu',
    label: '智谱清言（BigModel）',
    description: '智谱 AI 开放平台（OpenAI 兼容）',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    suggestedModels: ['glm-4-flash'],
    requiresApiKey: true
  },
  {
    id: 'siliconflow',
    label: '硅基流动（SiliconFlow）',
    description: 'SiliconFlow 模型服务（OpenAI 兼容）',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'https://api.siliconflow.cn/v1',
    suggestedModels: ['deepseek-ai/DeepSeek-V3'],
    requiresApiKey: true
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    description: 'OpenRouter 聚合端点（OpenAI 兼容）',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    suggestedModels: ['openai/gpt-4o-mini'],
    requiresApiKey: true
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    description: 'Gemini OpenAI 兼容端点',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    suggestedModels: ['gemini-2.5-flash'],
    requiresApiKey: true
  },
  {
    id: 'anthropic',
    label: 'Anthropic Claude',
    description: 'Anthropic Messages API',
    protocol: 'anthropic-messages',
    defaultBaseUrl: 'https://api.anthropic.com',
    suggestedModels: ['claude-sonnet-4-5'],
    requiresApiKey: true
  },
  {
    id: 'ollama',
    label: 'Ollama（本地）',
    description: '本机 Ollama 的 OpenAI 兼容端点，通常无需 API Key',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'http://localhost:11434/v1',
    suggestedModels: ['qwen2.5:7b'],
    requiresApiKey: false
  },
  {
    id: 'custom',
    label: '自定义 OpenAI 兼容端点',
    description: '任意兼容 OpenAI Chat Completions 的服务端点',
    protocol: 'openai-compatible',
    defaultBaseUrl: '',
    suggestedModels: [],
    requiresApiKey: false
  }
];

const TEMPLATE_BY_ID: ReadonlyMap<string, ProviderTemplate> = new Map(
  PROVIDER_TEMPLATES.map((template) => [template.id, template])
);

export function isProviderTemplateId(value: unknown): value is ProviderTemplateId {
  return typeof value === 'string' && TEMPLATE_BY_ID.has(value);
}

export function findProviderTemplate(value: unknown): ProviderTemplate | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  return TEMPLATE_BY_ID.get(value);
}

export function requireProviderTemplate(value: unknown): ProviderTemplate {
  const template = findProviderTemplate(value);
  if (!template) {
    throw new Error('未知的服务商模板');
  }
  return template;
}

/**
 * 校验并规范化 Base URL：要求 http/https、不带用户名密码和查询参数、去掉末尾斜杠。
 * 失败时抛出中文可读错误。
 */
export function normalizeBaseUrl(value: unknown): string {
  if (typeof value !== 'string') {
    throw new Error('Base URL 必须是文本');
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new Error('请填写 Base URL');
  }
  if (trimmed.length > MAX_BASE_URL_LENGTH) {
    throw new Error(`Base URL 不能超过 ${MAX_BASE_URL_LENGTH} 个字符`);
  }
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new Error('Base URL 不能包含控制字符');
  }
  if (/\s/.test(trimmed)) {
    throw new Error('Base URL 不能包含空白字符');
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error('Base URL 格式无效');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Base URL 必须使用 http 或 https 协议');
  }
  if (url.username.length > 0 || url.password.length > 0) {
    throw new Error('Base URL 不能包含用户名或密码');
  }
  if (url.search.length > 0) {
    throw new Error('Base URL 不能包含查询参数');
  }
  if (url.hash.length > 0) {
    throw new Error('Base URL 不能包含片段标识');
  }
  const pathname = url.pathname.replace(/\/+$/, '');
  return `${url.origin}${pathname}`;
}
