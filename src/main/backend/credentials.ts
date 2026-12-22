import type { Entry as KeyringEntry } from '@napi-rs/keyring';

/** 凭据存储抽象：只按账号读写密钥，不暴露任何文件路径或明文落盘能力。 */
export interface CredentialStore {
  setSecret(account: string, secret: string): Promise<void>;
  getSecret(account: string): Promise<string | null>;
  deleteSecret(account: string): Promise<void>;
}

/** 模型配置 API Key 在凭据存储中的账号约定。 */
export function modelApiKeyAccount(configId: string): string {
  return `model-api-key:${configId}`;
}

/**
 * 内存凭据存储：仅用于测试与 harness，不读写磁盘、不打印任何密钥。
 */
export class InMemoryCredentialStore implements CredentialStore {
  private readonly secrets = new Map<string, string>();

  constructor(initial?: Iterable<readonly [string, string]> | Record<string, string>) {
    if (!initial) return;
    if (typeof (initial as Iterable<readonly [string, string]>)[Symbol.iterator] === 'function') {
      for (const [account, secret] of initial as Iterable<readonly [string, string]>) {
        this.secrets.set(account, secret);
      }
      return;
    }
    for (const [account, secret] of Object.entries(initial as Record<string, string>)) {
      if (typeof secret === 'string') {
        this.secrets.set(account, secret);
      }
    }
  }

  async setSecret(account: string, secret: string): Promise<void> {
    this.secrets.set(account, secret);
  }

  async getSecret(account: string): Promise<string | null> {
    return this.secrets.get(account) ?? null;
  }

  async deleteSecret(account: string): Promise<void> {
    this.secrets.delete(account);
  }

  entries(): Array<[string, string]> {
    return [...this.secrets.entries()];
  }

  has(account: string): boolean {
    return this.secrets.has(account);
  }

  clear(): void {
    this.secrets.clear();
  }
}

/** 只依赖实际用到的三个同步方法，避免绑定原生 Entry 的其余实现细节。 */
export interface KeyringEntryLike {
  setPassword(secret: string): void;
  getPassword(): string | null;
  deletePassword(): boolean;
}

export type KeyringEntryFactory = (service: string, account: string) => KeyringEntryLike;

export interface KeyringCredentialStoreOptions {
  /** 默认 `'study-workbench'`。 */
  service?: string;
  createEntry?: KeyringEntryFactory;
}

type EntryResolver = (service: string, account: string) => KeyringEntryLike | Promise<KeyringEntryLike>;

export const DEFAULT_KEYRING_SERVICE = 'study-workbench';
export const KEYRING_UNAVAILABLE_MESSAGE = '无法访问 Windows 凭据管理器，请检查系统凭据服务是否可用';

/**
 * 默认工厂是惰性的：只有真正读写凭据时才动态加载原生模块，
 * 构造 store 或应用启动流程不会触碰 Windows 凭据管理器。
 */
async function createNativeKeyringEntry(service: string, account: string): Promise<KeyringEntryLike> {
  const keyring = await import('@napi-rs/keyring');
  const entry: KeyringEntry = new keyring.Entry(service, account);
  return entry;
}

function isNotFoundError(error: unknown): boolean {
  if (typeof error === 'object' && error !== null) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && /not[_\s-]?found|no[_\s-]?entry/i.test(code)) {
      return true;
    }
  }
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return /not[_\s-]?found|no\s+such|no\s+entry|does\s+not\s+exist|not\s+exist|找不到|未找到|不存在/i.test(
    message
  );
}

/**
 * 基于 `@napi-rs/keyring` 的 Windows 凭据管理器存储。
 * 所有原生异常都转换为固定中文提示，绝不把 secret 带进错误信息或日志。
 */
export class KeyringCredentialStore implements CredentialStore {
  private readonly service: string;
  private readonly resolveEntry: EntryResolver;

  constructor(options?: KeyringCredentialStoreOptions);
  constructor(service: string, createEntry?: KeyringEntryFactory);
  constructor(createEntry: KeyringEntryFactory);
  constructor(
    options?: KeyringCredentialStoreOptions | KeyringEntryFactory | string,
    maybeCreateEntry?: KeyringEntryFactory
  ) {
    if (typeof options === 'string') {
      this.service = options;
      this.resolveEntry = maybeCreateEntry ?? createNativeKeyringEntry;
    } else if (typeof options === 'function') {
      this.service = DEFAULT_KEYRING_SERVICE;
      this.resolveEntry = options;
    } else {
      this.service = options?.service ?? DEFAULT_KEYRING_SERVICE;
      this.resolveEntry = options?.createEntry ?? maybeCreateEntry ?? createNativeKeyringEntry;
    }
  }

  async setSecret(account: string, secret: string): Promise<void> {
    try {
      const entry = await this.resolveEntry(this.service, account);
      entry.setPassword(secret);
    } catch {
      throw new Error(KEYRING_UNAVAILABLE_MESSAGE);
    }
  }

  async getSecret(account: string): Promise<string | null> {
    try {
      const entry = await this.resolveEntry(this.service, account);
      const value = entry.getPassword();
      return typeof value === 'string' ? value : null;
    } catch {
      throw new Error(KEYRING_UNAVAILABLE_MESSAGE);
    }
  }

  async deleteSecret(account: string): Promise<void> {
    let entry: KeyringEntryLike;
    try {
      entry = await this.resolveEntry(this.service, account);
    } catch {
      throw new Error(KEYRING_UNAVAILABLE_MESSAGE);
    }
    try {
      entry.deletePassword();
    } catch (error) {
      if (isNotFoundError(error)) {
        return;
      }
      throw new Error(KEYRING_UNAVAILABLE_MESSAGE);
    }
  }
}
