// @vitest-environment jsdom
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import packageJson from '../../package.json';
import { modelApiKeyAccount } from '../../src/main/backend/credentials';
import { App } from '../../src/renderer/App';
import { APP_VERSION, OPEN_SOURCE_NOTICES, PRODUCT_NAME } from '../../src/shared/about';
import { MAX_AVATAR_BYTES, MAX_NICKNAME_LENGTH, type ModelConfig } from '../../src/shared/domain';
import {
  MAX_MODEL_CONFIG_NAME_LENGTH,
  MAX_MODEL_NAME_LENGTH
} from '../../src/shared/providers';
import { createWorkbenchHarness, type WorkbenchHarness } from '../helpers/workbench-harness';

type User = ReturnType<typeof userEvent.setup>;

const PIXEL_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const PIXEL_PNG_DATA_URL = `data:image/png;base64,${PIXEL_PNG_BASE64}`;

function makePngFile(name = 'avatar.png'): File {
  const binary = atob(PIXEL_PNG_BASE64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return new File([bytes], name, { type: 'image/png' });
}

function selectFile(input: HTMLInputElement, file: File): void {
  Object.defineProperty(input, 'files', {
    configurable: true,
    value: [file]
  });
  fireEvent.change(input);
}

async function renderHome(): Promise<ReturnType<typeof render>> {
  const view = render(<App />);
  await screen.findByRole('heading', { level: 1, name: '主页' });
  return view;
}

async function openProfile(user: User): Promise<ReturnType<typeof render>> {
  const view = await renderHome();
  await user.click(screen.getByRole('link', { name: '个人' }));
  expect(await screen.findByRole('heading', { level: 1, name: '个人' })).toBeInTheDocument();
  return view;
}

async function listFilesRecursive(root: string): Promise<string[]> {
  const files: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile()) {
        files.push(fullPath);
      }
    }
  };
  await walk(root);
  return files;
}

async function expectSecretsAbsentFromDataFiles(secrets: readonly string[]): Promise<void> {
  const files = await listFilesRecursive(harness.dataRoot);
  expect(files.length).toBeGreaterThan(0);
  for (const file of files) {
    const data = await fs.readFile(file);
    for (const secret of secrets) {
      expect(data.indexOf(Buffer.from(secret, 'utf8')), `${file} 不应包含明文 Key`).toBe(-1);
    }
  }
}

function expectNoSecretInVisibleText(...secrets: readonly string[]): void {
  const text = document.body.textContent ?? '';
  for (const secret of secrets) {
    expect(text).not.toContain(secret);
  }
}

function expectNoSecretInDom(...secrets: readonly string[]): void {
  const text = document.body.textContent ?? '';
  const html = document.body.innerHTML;
  for (const secret of secrets) {
    expect(text).not.toContain(secret);
    expect(html).not.toContain(secret);
  }
}

let harness: WorkbenchHarness;

async function seedModelConfig(input: {
  name: string;
  providerTemplateId: 'openai' | 'deepseek' | 'ollama' | 'custom';
  baseUrl: string;
  model: string;
  apiKey?: string;
}): Promise<ModelConfig> {
  const snapshot = await harness.api.createModelConfig(input);
  const created = snapshot.modelConfigs.find((config) => config.name === input.name);
  if (!created) {
    throw new Error(`未能创建测试用模型配置：${input.name}`);
  }
  return created;
}

function getModelSettings(): HTMLElement {
  return screen.getByRole('region', { name: '模型设置' });
}

function getModelItem(modelSection: HTMLElement, name: string): HTMLElement {
  return within(modelSection).getByRole('article', { name });
}

describe('个人设置与模型配置（BYOK）界面集成', () => {
  beforeEach(async () => {
    harness = await createWorkbenchHarness();
    window.workbench = harness.api;
    window.location.hash = '';
    delete document.documentElement.dataset.theme;
  });

  afterEach(async () => {
    cleanup();
    window.location.hash = '';
    delete document.documentElement.dataset.theme;
    Reflect.deleteProperty(window, 'workbench');
    await harness.dispose();
  });

  it('关于区展示产品名、版本与开源许可信息，版本号与 package.json 一致', async () => {
    const user = userEvent.setup();
    await openProfile(user);

    expect(APP_VERSION).toBe(packageJson.version);
    expect(APP_VERSION).toBe('0.1.0');
    expect(PRODUCT_NAME).toBe('香香软软小南梁专属可爱学习大集吧');
    expect(OPEN_SOURCE_NOTICES.length).toBeGreaterThan(0);

    const about = screen.getByRole('region', { name: '关于' });
    expect(within(about).getByText('香香软软小南梁专属可爱学习大集吧')).toBeInTheDocument();
    expect(within(about).getByText(`版本 ${APP_VERSION}`)).toBeInTheDocument();
    expect(about).toHaveTextContent(/版本\s*0\.1\.0/);

    const electronItem = within(about).getByText('Electron').closest('li');
    expect(electronItem).not.toBeNull();
    expect(electronItem).toHaveTextContent('MIT');
    expect(within(about).getAllByText('MIT').length).toBeGreaterThanOrEqual(1);
    expect(within(about).getByText('Apache-2.0')).toBeInTheDocument();
  });

  it('未配置模型时展示引导，且其它页面仍可正常渲染使用', async () => {
    const user = userEvent.setup();
    await openProfile(user);

    const modelSection = getModelSettings();
    expect(within(modelSection).getByText(/尚未配置模型/)).toBeInTheDocument();
    expect(within(modelSection).getByText(/其它功能仍可正常使用/)).toBeInTheDocument();
    expect(within(modelSection).queryByRole('article')).not.toBeInTheDocument();
    expect(within(modelSection).getByRole('button', { name: '添加模型配置' })).toBeInTheDocument();

    const sidebar = screen.getByRole('complementary', { name: '侧边栏' });

    await user.click(within(sidebar).getByRole('link', { name: '主页' }));
    expect(await screen.findByRole('heading', { level: 1, name: '主页' })).toBeInTheDocument();
    expect(screen.getByText('你好，今天想学什么？')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    await user.click(within(sidebar).getByRole('link', { name: '待办' }));
    expect(await screen.findByRole('heading', { level: 1, name: '待办' })).toBeInTheDocument();

    await user.click(within(sidebar).getByRole('button', { name: '默认工作区' }));
    expect(await screen.findByRole('heading', { level: 1, name: '默认工作区' })).toBeInTheDocument();
    expect(await screen.findByRole('textbox', { name: '输入消息' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await user.click(within(sidebar).getByRole('link', { name: '个人' }));
    expect(await screen.findByRole('region', { name: '模型设置' })).toBeInTheDocument();
    expect(screen.getByText(/尚未配置模型/)).toBeInTheDocument();
  });

  it('保存昵称后重启保留；非法昵称展示可读错误且不覆盖已保存值；可清空昵称', async () => {
    const user = userEvent.setup();
    let view = await openProfile(user);
    let identity = screen.getByRole('region', { name: '个人资料' });
    const nicknameInput = within(identity).getByLabelText('昵称');
    expect(nicknameInput).toHaveValue('');
    expect(within(identity).getByText('未设置昵称，仅保存在本机')).toBeInTheDocument();

    await user.type(nicknameInput, '小南梁同学');
    await user.click(within(identity).getByRole('button', { name: '保存昵称' }));
    expect(await within(identity).findByRole('status')).toHaveTextContent('昵称已保存');
    expect(within(identity).getByText('小南梁同学')).toBeInTheDocument();
    expect((await harness.api.getSnapshot()).profile.nickname).toBe('小南梁同学');

    await user.clear(nicknameInput);
    const tooLongNickname = '学'.repeat(MAX_NICKNAME_LENGTH + 1);
    await user.type(nicknameInput, tooLongNickname);
    expect(nicknameInput).toHaveValue(tooLongNickname);
    await user.click(within(identity).getByRole('button', { name: '保存昵称' }));
    expect(await within(identity).findByRole('alert')).toHaveTextContent(
      `昵称不能超过 ${MAX_NICKNAME_LENGTH} 个字符`
    );
    expect(within(identity).queryByRole('status')).not.toBeInTheDocument();
    expect(within(identity).getByLabelText('昵称')).toBeInTheDocument();
    expect((await harness.api.getSnapshot()).profile.nickname).toBe('小南梁同学');

    view.unmount();
    await harness.restart();
    view = render(<App />);
    expect(await screen.findByRole('heading', { level: 1, name: '个人' })).toBeInTheDocument();
    identity = await screen.findByRole('region', { name: '个人资料' });
    expect(within(identity).getByLabelText('昵称')).toHaveValue('小南梁同学');
    expect(within(identity).getByText('小南梁同学')).toBeInTheDocument();
    expect(within(identity).queryByRole('alert')).not.toBeInTheDocument();

    const restartedInput = within(identity).getByLabelText('昵称');
    await user.clear(restartedInput);
    await user.click(within(identity).getByRole('button', { name: '保存昵称' }));
    expect(await within(identity).findByRole('status')).toHaveTextContent('昵称已保存');
    await waitFor(() =>
      expect(within(identity).queryByText('未设置昵称，仅保存在本机')).toBeInTheDocument()
    );
    expect((await harness.api.getSnapshot()).profile.nickname).toBe('');
  });

  it('昵称按码点支持 24 个 emoji 并持久化', async () => {
    const user = userEvent.setup();
    await openProfile(user);
    const identity = screen.getByRole('region', { name: '个人资料' });
    const input = within(identity).getByLabelText('昵称');
    const emojiNickname = '😀'.repeat(MAX_NICKNAME_LENGTH);

    await user.type(input, emojiNickname);
    expect(input).toHaveValue(emojiNickname);
    await user.click(within(identity).getByRole('button', { name: '保存昵称' }));
    expect(await within(identity).findByRole('status')).toHaveTextContent('昵称已保存');
    expect((await harness.api.getSnapshot()).profile.nickname).toBe(emojiNickname);
  });

  it('上传合法头像后显示并跨重启保留，非法文件给出可读错误并保留原头像，可移除头像', async () => {
    const user = userEvent.setup();
    let view = await openProfile(user);
    let identity = screen.getByRole('region', { name: '个人资料' });
    const fileInput = within(identity).getByLabelText('选择头像');
    expect(fileInput).toHaveAttribute('type', 'file');
    expect(within(identity).queryByRole('img', { name: '头像' })).not.toBeInTheDocument();

    await user.upload(fileInput, makePngFile());
    const image = await within(identity).findByRole('img', { name: '头像' });
    expect(image).toHaveAttribute('src', PIXEL_PNG_DATA_URL);
    expect(await within(identity).findByRole('status')).toHaveTextContent('头像已更新');
    expect(within(identity).getByRole('button', { name: '移除头像' })).toBeInTheDocument();
    expect(await harness.api.getProfileAvatar()).toBe(PIXEL_PNG_DATA_URL);
    expect((await harness.api.getSnapshot()).profile.hasAvatar).toBe(true);

    const invalidInput = within(identity).getByLabelText('选择头像');
    selectFile(
      invalidInput as HTMLInputElement,
      new File(['not an image'], 'notes.txt', { type: 'text/plain' })
    );
    expect(await within(identity).findByRole('alert')).toHaveTextContent(
      '头像仅支持 PNG、JPEG、WebP 或 GIF 格式的图片'
    );
    expect(within(identity).getByRole('img', { name: '头像' })).toHaveAttribute(
      'src',
      PIXEL_PNG_DATA_URL
    );
    expect((await harness.api.getSnapshot()).profile.hasAvatar).toBe(true);
    expect(await harness.api.getProfileAvatar()).toBe(PIXEL_PNG_DATA_URL);

    selectFile(
      invalidInput as HTMLInputElement,
      new File([new Uint8Array(MAX_AVATAR_BYTES + 1)], 'too-big.png', { type: 'image/png' })
    );
    await waitFor(() =>
      expect(within(identity).getByRole('alert')).toHaveTextContent('头像图片不能超过 1 MB')
    );
    expect(await harness.api.getProfileAvatar()).toBe(PIXEL_PNG_DATA_URL);

    view.unmount();
    await harness.restart();
    view = render(<App />);
    expect(await screen.findByRole('heading', { level: 1, name: '个人' })).toBeInTheDocument();
    identity = await screen.findByRole('region', { name: '个人资料' });
    const persistedImage = await within(identity).findByRole('img', { name: '头像' });
    expect(persistedImage).toHaveAttribute('src', PIXEL_PNG_DATA_URL);
    expect(within(identity).getByRole('button', { name: '移除头像' })).toBeInTheDocument();

    await user.click(within(identity).getByRole('button', { name: '移除头像' }));
    expect(await within(identity).findByRole('status')).toHaveTextContent('头像已移除');
    await waitFor(() =>
      expect(within(identity).queryByRole('img', { name: '头像' })).not.toBeInTheDocument()
    );
    expect(within(identity).queryByRole('button', { name: '移除头像' })).not.toBeInTheDocument();
    expect((await harness.api.getSnapshot()).profile.hasAvatar).toBe(false);
    expect(await harness.api.getProfileAvatar()).toBeNull();
  });

  it('外观切换即时生效并同步 aria-pressed，重启后保持；样式仅使用设计令牌且无硬编码颜色', async () => {
    const user = userEvent.setup();
    let view = await openProfile(user);
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'));

    let appearance = screen.getByRole('region', { name: '外观' });
    expect(within(appearance).getByRole('button', { name: '深色' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(within(appearance).getByRole('button', { name: '浅色' })).toHaveAttribute(
      'aria-pressed',
      'false'
    );

    await user.click(within(appearance).getByRole('button', { name: '浅色' }));
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('light'));
    expect(within(appearance).getByRole('button', { name: '浅色' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(within(appearance).getByRole('button', { name: '深色' })).toHaveAttribute(
      'aria-pressed',
      'false'
    );
    expect(await within(appearance).findByRole('status')).toHaveTextContent('外观已切换为浅色');
    expect((await harness.api.getSnapshot()).settings.theme).toBe('light');

    view.unmount();
    document.documentElement.dataset.theme = 'dark';
    await harness.restart();
    view = render(<App />);
    expect(await screen.findByRole('heading', { level: 1, name: '个人' })).toBeInTheDocument();
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('light'));
    appearance = screen.getByRole('region', { name: '外观' });
    expect(within(appearance).getByRole('button', { name: '浅色' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(within(appearance).getByRole('button', { name: '深色' })).toHaveAttribute(
      'aria-pressed',
      'false'
    );

    await user.click(within(appearance).getByRole('button', { name: '深色' }));
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'));
    expect(within(appearance).getByRole('button', { name: '深色' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(await within(appearance).findByRole('status')).toHaveTextContent('外观已切换为深色');
    expect((await harness.api.getSnapshot()).settings.theme).toBe('dark');

    const allowedKeywords = /\b(transparent|currentColor|inherit|none|initial|unset)\b/gi;
    const namedColors =
      /\b(white|black|red|blue|green|yellow|orange|purple|pink|gray|grey|brown|cyan|magenta|silver|gold|navy|teal|maroon|olive|lime|aqua|fuchsia)\b/i;

    for (const fileName of ['profile.css', 'model-settings.css']) {
      const filePath = path.join(process.cwd(), 'src', 'renderer', 'styles', fileName);
      const css = await fs.readFile(filePath, 'utf8');
      const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
      expect(withoutComments, fileName).toMatch(/var\(--/);
      expect(withoutComments, fileName).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(withoutComments, fileName).not.toMatch(/\brgba?\(/i);
      expect(withoutComments, fileName).not.toMatch(/\bhsla?\(/i);

      const declarations = [...withoutComments.matchAll(/([a-z-]+)\s*:\s*([^;{}]+);/gi)];
      expect(declarations.length, fileName).toBeGreaterThan(0);
      for (const match of declarations) {
        const property = match[1] ?? '';
        const value = match[2] ?? '';
        const withoutAllowed = value.replace(allowedKeywords, '');
        expect(namedColors.test(withoutAllowed), `${fileName} ${property}: ${value}`).toBe(false);
      }
    }
  });

  it('通过服务商模板创建模型配置：自动填充、首条默认、凭据不回显且不落明文', async () => {
    const user = userEvent.setup();
    await openProfile(user);
    const modelSection = getModelSettings();
    expect(within(modelSection).getByText(/尚未配置模型/)).toBeInTheDocument();

    await user.click(within(modelSection).getByRole('button', { name: '添加模型配置' }));
    const form = await within(modelSection).findByRole('form', { name: '添加模型配置' });
    const templateSelect = within(form).getByLabelText('服务商模板');
    const baseUrlInput = within(form).getByLabelText('Base URL');
    const modelInput = within(form).getByLabelText('模型名');
    const apiKeyInput = within(form).getByLabelText('API Key');

    expect(templateSelect).toHaveValue('openai');
    expect(baseUrlInput).toHaveValue('https://api.openai.com/v1');
    expect(modelInput).toHaveValue('gpt-4o-mini');
    expect(apiKeyInput).toHaveAttribute('type', 'password');
    expect(apiKeyInput).toHaveAttribute('autocomplete', 'off');

    await user.selectOptions(templateSelect, 'deepseek');
    expect(templateSelect).toHaveDisplayValue('DeepSeek');
    expect(baseUrlInput).toHaveValue('https://api.deepseek.com/v1');
    expect(modelInput).toHaveValue('deepseek-chat');

    await user.type(within(form).getByLabelText('配置名称'), 'DeepSeek 主力');
    const secret = 'sk-create-secret-123';
    await user.type(apiKeyInput, secret);
    expect(apiKeyInput).toHaveValue(secret);
    expect(apiKeyInput).toHaveAttribute('type', 'password');
    expectNoSecretInVisibleText(secret);

    await user.click(within(form).getByRole('button', { name: '保存配置' }));
    await waitFor(() =>
      expect(within(modelSection).queryByRole('form', { name: '添加模型配置' })).not.toBeInTheDocument()
    );
    await waitFor(() =>
      expect(within(modelSection).getByRole('status')).toHaveTextContent('模型配置已保存')
    );
    expect(screen.queryByLabelText('API Key')).not.toBeInTheDocument();
    expect(within(modelSection).queryByText(/尚未配置模型/)).not.toBeInTheDocument();

    const item = getModelItem(modelSection, 'DeepSeek 主力');
    expect(within(item).getByRole('heading', { level: 3, name: 'DeepSeek 主力' })).toBeInTheDocument();
    expect(within(item).getByText('默认模型')).toBeInTheDocument();
    expect(within(item).getByText('DeepSeek')).toBeInTheDocument();
    expect(within(item).getByText('deepseek-chat')).toBeInTheDocument();
    expect(within(item).getByText('https://api.deepseek.com/v1')).toBeInTheDocument();
    expect(within(item).getByText('API Key 已保存（不回显）')).toBeInTheDocument();
    expect(within(item).queryByRole('button', { name: '设为默认' })).not.toBeInTheDocument();

    expectNoSecretInDom(secret);
    const snapshot = await harness.api.getSnapshot();
    expect(snapshot.modelConfigs).toHaveLength(1);
    expect(snapshot.defaultModelConfigId).toBe(snapshot.modelConfigs[0]!.id);
    const config = snapshot.modelConfigs[0]!;
    expect(config).toMatchObject({
      name: 'DeepSeek 主力',
      providerTemplateId: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      hasApiKey: true
    });
    expect(config).not.toHaveProperty('apiKey');
    expect(Object.keys(config).sort()).toEqual([
      'baseUrl',
      'capabilities',
      'createdAt',
      'hasApiKey',
      'id',
      'model',
      'name',
      'providerTemplateId',
      'updatedAt'
    ]);
    expect(JSON.stringify(snapshot)).not.toContain(secret);
    expect(await harness.credentialStore.getSecret(modelApiKeyAccount(config.id))).toBe(secret);
    const modelsText = await fs.readFile(path.join(harness.dataRoot, 'models.json'), 'utf8');
    expect(modelsText).not.toContain(secret);
    expect(modelsText).not.toContain('"apiKey"');
    await expectSecretsAbsentFromDataFiles([secret]);
  });

  it('配置名称与模型名按码点支持 emoji，超长名称显示可读错误且不新增配置', async () => {
    const user = userEvent.setup();
    await openProfile(user);
    const modelSection = getModelSettings();
    const emojiName = '😀'.repeat(MAX_MODEL_CONFIG_NAME_LENGTH / 2 + 1);
    const emojiModel = '🧠'.repeat(MAX_MODEL_NAME_LENGTH / 2 + 1);

    await user.click(within(modelSection).getByRole('button', { name: '添加模型配置' }));
    let form = await within(modelSection).findByRole('form', { name: '添加模型配置' });
    await user.selectOptions(within(form).getByLabelText('服务商模板'), 'ollama');
    await user.type(within(form).getByLabelText('配置名称'), emojiName);
    expect(within(form).getByLabelText('配置名称')).toHaveValue(emojiName);
    await user.clear(within(form).getByLabelText('模型名'));
    await user.type(within(form).getByLabelText('模型名'), emojiModel);
    expect(within(form).getByLabelText('模型名')).toHaveValue(emojiModel);
    await user.click(within(form).getByRole('button', { name: '保存配置' }));

    await waitFor(() =>
      expect(within(modelSection).getByRole('status')).toHaveTextContent('模型配置已保存')
    );
    const item = getModelItem(modelSection, emojiName);
    expect(within(item).getByText(emojiModel)).toBeInTheDocument();
    const saved = (await harness.api.getSnapshot()).modelConfigs[0]!;
    expect(saved.name).toBe(emojiName);
    expect(saved.model).toBe(emojiModel);

    await user.click(within(modelSection).getByRole('button', { name: '添加模型配置' }));
    form = await within(modelSection).findByRole('form', { name: '添加模型配置' });
    await user.selectOptions(within(form).getByLabelText('服务商模板'), 'ollama');
    const tooLongName = '超'.repeat(MAX_MODEL_CONFIG_NAME_LENGTH + 1);
    await user.type(within(form).getByLabelText('配置名称'), tooLongName);
    expect(within(form).getByLabelText('配置名称')).toHaveValue(tooLongName);
    await user.click(within(form).getByRole('button', { name: '保存配置' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent(
      `模型配置名称不能超过 ${MAX_MODEL_CONFIG_NAME_LENGTH} 个字符`
    );
    expect((await harness.api.getSnapshot()).modelConfigs).toHaveLength(1);
  });

  it('创建表单校验失败时展示可读原因并保留表单，不新增配置；本地模板可无 Key 创建', async () => {
    const user = userEvent.setup();
    await openProfile(user);
    const modelSection = getModelSettings();

    await user.click(within(modelSection).getByRole('button', { name: '添加模型配置' }));
    let form = await within(modelSection).findByRole('form', { name: '添加模型配置' });
    await user.type(within(form).getByLabelText('配置名称'), '缺 Key 配置');
    await user.click(within(form).getByRole('button', { name: '保存配置' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent('请填写 API Key');
    expect(within(modelSection).getByRole('form', { name: '添加模型配置' })).toBeInTheDocument();
    expect((await harness.api.getSnapshot()).modelConfigs).toEqual([]);

    const baseUrlInput = within(form).getByLabelText('Base URL');
    await user.clear(baseUrlInput);
    await user.type(baseUrlInput, 'ftp://example.com/v1');
    await user.type(within(form).getByLabelText('API Key'), 'sk-validation-secret');
    await user.click(within(form).getByRole('button', { name: '保存配置' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent(
      'Base URL 必须使用 http 或 https 协议'
    );
    expect(within(modelSection).queryByRole('article')).not.toBeInTheDocument();
    expect((await harness.api.getSnapshot()).modelConfigs).toEqual([]);

    await user.clear(within(form).getByLabelText('配置名称'));
    await user.clear(baseUrlInput);
    await user.type(baseUrlInput, 'https://api.example.com/v1');
    await user.click(within(form).getByRole('button', { name: '保存配置' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent('模型配置名称不能为空');
    expect(within(modelSection).queryByRole('article')).not.toBeInTheDocument();
    expect((await harness.api.getSnapshot()).modelConfigs).toEqual([]);
    expect(await harness.credentialStore.entries()).toEqual([]);

    await user.click(within(form).getByRole('button', { name: '取消' }));
    expect(within(modelSection).queryByRole('form', { name: '添加模型配置' })).not.toBeInTheDocument();
    expectNoSecretInDom('sk-validation-secret');

    await user.click(within(modelSection).getByRole('button', { name: '添加模型配置' }));
    form = await within(modelSection).findByRole('form', { name: '添加模型配置' });
    await user.selectOptions(within(form).getByLabelText('服务商模板'), 'ollama');
    expect(within(form).getByLabelText('Base URL')).toHaveValue('http://localhost:11434/v1');
    expect(within(form).getByLabelText('模型名')).toHaveValue('qwen2.5:7b');
    expect(within(form).getByLabelText('API Key')).toHaveAttribute(
      'placeholder',
      '可选（本地服务可留空）'
    );
    await user.type(within(form).getByLabelText('配置名称'), '本地 Ollama');
    await user.click(within(form).getByRole('button', { name: '保存配置' }));

    await waitFor(() =>
      expect(within(modelSection).getByRole('status')).toHaveTextContent('模型配置已保存')
    );
    const item = getModelItem(modelSection, '本地 Ollama');
    expect(within(item).getByText('未设置 API Key')).toBeInTheDocument();
    expect(within(item).getByText('默认模型')).toBeInTheDocument();
    expect(within(item).getByText('Ollama（本地）')).toBeInTheDocument();
    const snapshot = await harness.api.getSnapshot();
    expect(snapshot.modelConfigs).toHaveLength(1);
    expect(snapshot.modelConfigs[0]).toMatchObject({
      providerTemplateId: 'ollama',
      baseUrl: 'http://localhost:11434/v1',
      model: 'qwen2.5:7b',
      hasApiKey: false
    });
    expect(harness.credentialStore.entries()).toEqual([]);
  });

  it('编辑配置预填字段且 Key 留空，留空保存保留原凭据，填写新 Key 则替换且从不回显', async () => {
    const user = userEvent.setup();
    const oldSecret = 'sk-edit-old-secret';
    const newSecret = 'sk-edit-new-secret';
    const seeded = await seedModelConfig({
      name: 'OpenAI 旧名',
      providerTemplateId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: oldSecret
    });
    await openProfile(user);
    const modelSection = getModelSettings();
    expectNoSecretInDom(oldSecret);

    await user.click(within(getModelItem(modelSection, 'OpenAI 旧名')).getByRole('button', { name: '编辑' }));
    let form = await within(modelSection).findByRole('form', { name: '编辑模型配置' });
    expect(within(form).getByRole('heading', { level: 3, name: '编辑模型配置' })).toBeInTheDocument();
    expect(within(form).getByLabelText('配置名称')).toHaveValue('OpenAI 旧名');
    expect(within(form).getByLabelText('服务商模板')).toHaveValue('openai');
    expect(within(form).getByLabelText('Base URL')).toHaveValue('https://api.openai.com/v1');
    expect(within(form).getByLabelText('模型名')).toHaveValue('gpt-4o-mini');

    const apiKeyInput = within(form).getByLabelText('API Key');
    expect(apiKeyInput).toHaveValue('');
    expect(apiKeyInput).toHaveAttribute('type', 'password');
    expect(apiKeyInput).toHaveAttribute('placeholder', '已保存，留空保持不变');
    expect(within(form).getByText(/已保存 API Key（不回显）/)).toBeInTheDocument();
    expectNoSecretInDom(oldSecret);

    await user.click(within(form).getByRole('button', { name: '测试连接' }));
    expect(await within(form).findByRole('status')).toHaveTextContent('连接成功');

    await user.clear(within(form).getByLabelText('配置名称'));
    await user.type(within(form).getByLabelText('配置名称'), 'OpenAI 新名');
    await user.clear(within(form).getByLabelText('模型名'));
    await user.type(within(form).getByLabelText('模型名'), 'gpt-4.1-mini');
    await user.click(within(form).getByRole('button', { name: '保存配置' }));

    expect(await within(modelSection).findByRole('status')).toHaveTextContent('模型配置已更新');
    expect(within(modelSection).queryByRole('form', { name: '编辑模型配置' })).not.toBeInTheDocument();
    let item = getModelItem(modelSection, 'OpenAI 新名');
    expect(within(item).getByText('gpt-4.1-mini')).toBeInTheDocument();
    expect(within(item).getByText('https://api.openai.com/v1')).toBeInTheDocument();
    expect(within(item).getByText('API Key 已保存（不回显）')).toBeInTheDocument();
    expect(await harness.credentialStore.getSecret(modelApiKeyAccount(seeded.id))).toBe(oldSecret);
    let snapshot = await harness.api.getSnapshot();
    expect(snapshot.modelConfigs[0]).toMatchObject({
      id: seeded.id,
      name: 'OpenAI 新名',
      model: 'gpt-4.1-mini',
      hasApiKey: true
    });
    expect(snapshot.modelConfigs[0]).not.toHaveProperty('apiKey');
    expectNoSecretInDom(oldSecret);

    await user.click(within(item).getByRole('button', { name: '编辑' }));
    form = await within(modelSection).findByRole('form', { name: '编辑模型配置' });
    await user.clear(within(form).getByLabelText('配置名称'));
    await user.type(within(form).getByLabelText('配置名称'), '   ');
    await user.click(within(form).getByRole('button', { name: '保存配置' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent('模型配置名称不能为空');
    expect(within(modelSection).getByRole('form', { name: '编辑模型配置' })).toBeInTheDocument();
    expect((await harness.api.getSnapshot()).modelConfigs[0]!.name).toBe('OpenAI 新名');
    await user.click(within(form).getByRole('button', { name: '取消' }));
    expect(within(modelSection).queryByRole('form', { name: '编辑模型配置' })).not.toBeInTheDocument();

    await user.click(within(getModelItem(modelSection, 'OpenAI 新名')).getByRole('button', { name: '编辑' }));
    form = await within(modelSection).findByRole('form', { name: '编辑模型配置' });
    const newKeyInput = within(form).getByLabelText('API Key');
    expect(newKeyInput).toHaveValue('');
    await user.type(newKeyInput, newSecret);
    expect(newKeyInput).toHaveValue(newSecret);
    expect(newKeyInput).toHaveAttribute('type', 'password');
    expectNoSecretInVisibleText(oldSecret, newSecret);
    await user.click(within(form).getByRole('button', { name: '保存配置' }));

    expect(await within(modelSection).findByRole('status')).toHaveTextContent('模型配置已更新');
    expect(await harness.credentialStore.getSecret(modelApiKeyAccount(seeded.id))).toBe(newSecret);
    snapshot = await harness.api.getSnapshot();
    expect(snapshot.modelConfigs[0]).toMatchObject({
      id: seeded.id,
      name: 'OpenAI 新名',
      model: 'gpt-4.1-mini',
      hasApiKey: true
    });
    expect(JSON.stringify(snapshot)).not.toContain(newSecret);
    expectNoSecretInDom(oldSecret, newSecret);
    await expectSecretsAbsentFromDataFiles([oldSecret, newSecret]);

    item = getModelItem(modelSection, 'OpenAI 新名');
    expect(within(item).getByText('API Key 已保存（不回显）')).toBeInTheDocument();
  });

  it('测试连接：列表项对可用 Key 成功、无效 Key 与不可达端点给出可读失败原因；草稿测试不保存配置', async () => {
    const user = userEvent.setup();
    const validSecret = 'sk-connect-valid-secret';
    const invalidSecret = 'sk-connect-bad-invalid';
    const unreachableSecret = 'sk-connect-unreachable-secret';
    await seedModelConfig({
      name: '可用配置',
      providerTemplateId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: validSecret
    });
    await seedModelConfig({
      name: '无效密钥',
      providerTemplateId: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      apiKey: invalidSecret
    });
    await seedModelConfig({
      name: '不可达端点',
      providerTemplateId: 'openai',
      baseUrl: 'https://unreachable.invalid/v1',
      model: 'gpt-4o-mini',
      apiKey: unreachableSecret
    });
    await openProfile(user);
    const modelSection = getModelSettings();
    expectNoSecretInDom(validSecret, invalidSecret, unreachableSecret);

    const validItem = getModelItem(modelSection, '可用配置');
    await user.click(within(validItem).getByRole('button', { name: '测试连接' }));
    expect(await within(validItem).findByRole('status')).toHaveTextContent('连接成功');
    expect(within(validItem).queryByRole('alert')).not.toBeInTheDocument();

    const invalidItem = getModelItem(modelSection, '无效密钥');
    await user.click(within(invalidItem).getByRole('button', { name: '测试连接' }));
    expect(await within(invalidItem).findByRole('alert')).toHaveTextContent('API Key 无效或已过期');
    expect(within(invalidItem).queryByRole('status')).not.toBeInTheDocument();

    const unreachableItem = getModelItem(modelSection, '不可达端点');
    await user.click(within(unreachableItem).getByRole('button', { name: '测试连接' }));
    expect(await within(unreachableItem).findByRole('alert')).toHaveTextContent(/无法连接/);
    expect(within(unreachableItem).queryByRole('status')).not.toBeInTheDocument();
    expectNoSecretInDom(validSecret, invalidSecret, unreachableSecret);

    await user.click(within(modelSection).getByRole('button', { name: '添加模型配置' }));
    const form = await within(modelSection).findByRole('form', { name: '添加模型配置' });
    await user.selectOptions(within(form).getByLabelText('服务商模板'), 'custom');
    expect(within(form).getByLabelText('Base URL')).toHaveValue('');
    await user.type(within(form).getByLabelText('配置名称'), '草稿测试');
    const baseUrlInput = within(form).getByLabelText('Base URL');
    await user.type(baseUrlInput, 'https://unreachable.invalid/v1');
    await user.type(within(form).getByLabelText('模型名'), 'draft-model');
    const draftSecret = 'sk-draft-connection-secret';
    await user.type(within(form).getByLabelText('API Key'), draftSecret);
    expectNoSecretInVisibleText(draftSecret);

    await user.click(within(form).getByRole('button', { name: '测试连接' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent(/无法连接/);

    await user.clear(baseUrlInput);
    await user.type(baseUrlInput, 'https://api.example.com/v1');
    await user.click(within(form).getByRole('button', { name: '测试连接' }));
    expect(await within(form).findByRole('status')).toHaveTextContent('连接成功');
    expect(within(form).queryByRole('alert')).not.toBeInTheDocument();

    await user.click(within(form).getByRole('button', { name: '取消' }));
    expect(within(modelSection).queryByRole('form', { name: '添加模型配置' })).not.toBeInTheDocument();
    expect((await harness.api.getSnapshot()).modelConfigs).toHaveLength(3);
    expect(harness.credentialStore.entries()).toHaveLength(3);
    expectNoSecretInDom(validSecret, invalidSecret, unreachableSecret, draftSecret);
  });

  it('设置默认模型后徽标与按钮即时切换，重启后默认模型仍保留', async () => {
    const user = userEvent.setup();
    const secretA = 'sk-default-a-secret';
    const secretB = 'sk-default-b-secret';
    const first = await seedModelConfig({
      name: '配置 A',
      providerTemplateId: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      apiKey: secretA
    });
    const second = await seedModelConfig({
      name: '配置 B',
      providerTemplateId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: secretB
    });

    let view = await openProfile(user);
    const modelSection = getModelSettings();
    const itemA = getModelItem(modelSection, '配置 A');
    const itemB = getModelItem(modelSection, '配置 B');
    expect(within(itemA).getByText('默认模型')).toBeInTheDocument();
    expect(within(itemA).queryByRole('button', { name: '设为默认' })).not.toBeInTheDocument();
    expect(within(itemB).queryByText('默认模型')).not.toBeInTheDocument();
    expect((await harness.api.getSnapshot()).defaultModelConfigId).toBe(first.id);

    await user.click(within(itemB).getByRole('button', { name: '设为默认' }));
    await waitFor(() => expect(within(itemB).getByText('默认模型')).toBeInTheDocument());
    expect(within(itemB).queryByRole('button', { name: '设为默认' })).not.toBeInTheDocument();
    expect(within(itemA).queryByText('默认模型')).not.toBeInTheDocument();
    expect(within(itemA).getByRole('button', { name: '设为默认' })).toBeInTheDocument();

    const switched = await harness.api.getSnapshot();
    expect(switched.defaultModelConfigId).toBe(second.id);
    const modelsJson = JSON.parse(
      await fs.readFile(path.join(harness.dataRoot, 'models.json'), 'utf8')
    ) as { defaultModelConfigId: string; configs: ModelConfig[] };
    expect(modelsJson.defaultModelConfigId).toBe(second.id);
    expect(JSON.stringify(modelsJson)).not.toContain(secretA);
    expect(JSON.stringify(modelsJson)).not.toContain(secretB);
    expectNoSecretInDom(secretA, secretB);

    view.unmount();
    await harness.restart();
    view = render(<App />);
    expect(await screen.findByRole('heading', { level: 1, name: '个人' })).toBeInTheDocument();
    const restartedSection = getModelSettings();
    const restartedB = getModelItem(restartedSection, '配置 B');
    const restartedA = getModelItem(restartedSection, '配置 A');
    expect(within(restartedB).getByText('默认模型')).toBeInTheDocument();
    expect(within(restartedB).queryByRole('button', { name: '设为默认' })).not.toBeInTheDocument();
    expect(within(restartedA).queryByText('默认模型')).not.toBeInTheDocument();
    expect(within(restartedA).getByRole('button', { name: '设为默认' })).toBeInTheDocument();
    expect((await harness.api.getSnapshot()).defaultModelConfigId).toBe(second.id);
  });

  it('删除配置需要确认：取消与 Esc 保留；删除默认项回退默认；删除最后一项回到空态并清理凭据', async () => {
    const user = userEvent.setup();
    const secretA = 'sk-delete-a-secret';
    const secretB = 'sk-delete-b-secret';
    await seedModelConfig({
      name: '配置 A',
      providerTemplateId: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      apiKey: secretA
    });
    const second = await seedModelConfig({
      name: '配置 B',
      providerTemplateId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: secretB
    });
    await openProfile(user);
    const modelSection = getModelSettings();

    const first = (
      await harness.api.getSnapshot()
    ).modelConfigs.find((config) => config.name === '配置 A')!;
    const itemA = getModelItem(modelSection, '配置 A');
    const itemB = getModelItem(modelSection, '配置 B');
    expect(within(itemA).getByText('默认模型')).toBeInTheDocument();

    await user.click(within(itemA).getByRole('button', { name: '删除' }));
    let dialog = await screen.findByRole('dialog', { name: '删除模型配置' });
    expect(within(dialog).getByText(/配置 A/)).toBeInTheDocument();
    expect(within(dialog).getByText(/凭据管理器/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: '取消' })).toHaveFocus();
    await user.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(getModelItem(modelSection, '配置 A')).toBeInTheDocument();

    await user.click(within(getModelItem(modelSection, '配置 A')).getByRole('button', { name: '删除' }));
    dialog = await screen.findByRole('dialog', { name: '删除模型配置' });
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(getModelItem(modelSection, '配置 A')).toBeInTheDocument();
    expect((await harness.api.getSnapshot()).modelConfigs).toHaveLength(2);

    await user.click(within(itemB).getByRole('button', { name: '设为默认' }));
    await waitFor(() =>
      expect(within(getModelItem(modelSection, '配置 B')).getByText('默认模型')).toBeInTheDocument()
    );
    expect((await harness.api.getSnapshot()).defaultModelConfigId).toBe(second.id);

    await user.click(within(getModelItem(modelSection, '配置 B')).getByRole('button', { name: '删除' }));
    dialog = await screen.findByRole('dialog', { name: '删除模型配置' });
    expect(within(dialog).getByText(/配置 B/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: '确认删除' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(within(modelSection).queryByRole('article', { name: '配置 B' })).not.toBeInTheDocument();
    expect(await within(modelSection).findByRole('status')).toHaveTextContent('模型配置已删除');
    expect(within(getModelItem(modelSection, '配置 A')).getByText('默认模型')).toBeInTheDocument();
    expect(await harness.credentialStore.getSecret(modelApiKeyAccount(first.id))).toBe(secretA);
    expect(await harness.credentialStore.getSecret(modelApiKeyAccount(second.id))).toBeNull();
    expect((await harness.api.getSnapshot()).defaultModelConfigId).toBe(first.id);
    expectNoSecretInDom(secretA, secretB);

    await user.click(within(getModelItem(modelSection, '配置 A')).getByRole('button', { name: '删除' }));
    dialog = await screen.findByRole('dialog', { name: '删除模型配置' });
    await user.click(within(dialog).getByRole('button', { name: '确认删除' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(within(modelSection).queryByRole('article')).not.toBeInTheDocument();
    expect(within(modelSection).getByText(/尚未配置模型/)).toBeInTheDocument();
    expect(await within(modelSection).findByRole('status')).toHaveTextContent('模型配置已删除');
    const finalSnapshot = await harness.api.getSnapshot();
    expect(finalSnapshot.modelConfigs).toEqual([]);
    expect(finalSnapshot.defaultModelConfigId).toBeNull();
    expect(harness.credentialStore.entries()).toEqual([]);
    expectNoSecretInDom(secretA, secretB);
    await expectSecretsAbsentFromDataFiles([secretA, secretB]);
  });

  it('A4：File.type 为空时按魔数嗅探 1×1 PNG，生成正确 data URL 并跨重启保留', async () => {
    const user = userEvent.setup();
    let view = await openProfile(user);
    let identity = screen.getByRole('region', { name: '个人资料' });
    const binary = atob(PIXEL_PNG_BASE64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    const emptyMimeFile = new File([bytes], 'avatar.bin', { type: '' });
    expect(emptyMimeFile.type).toBe('');

    const fileInput = within(identity).getByLabelText('选择头像') as HTMLInputElement;
    selectFile(fileInput, emptyMimeFile);
    const image = await within(identity).findByRole('img', { name: '头像' });
    expect(image).toHaveAttribute('src', PIXEL_PNG_DATA_URL);
    expect(await within(identity).findByRole('status')).toHaveTextContent('头像已更新');
    expect(await harness.api.getProfileAvatar()).toBe(PIXEL_PNG_DATA_URL);

    view.unmount();
    await harness.restart();
    view = render(<App />);
    expect(await screen.findByRole('heading', { level: 1, name: '个人' })).toBeInTheDocument();
    identity = await screen.findByRole('region', { name: '个人资料' });
    expect(await within(identity).findByRole('img', { name: '头像' })).toHaveAttribute(
      'src',
      PIXEL_PNG_DATA_URL
    );
  });

  it('A1：编辑时修改模板/端点且留空 Key 会提示并要求重填；切到免 Key 模板保存时自动移除旧 Key', async () => {
    const user = userEvent.setup();
    const oldSecret = 'sk-old-endpoint-secret';
    const seeded = await seedModelConfig({
      name: 'OpenAI',
      providerTemplateId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: oldSecret
    });
    const account = modelApiKeyAccount(seeded.id);
    await openProfile(user);
    const modelSection = getModelSettings();
    await user.click(within(getModelItem(modelSection, 'OpenAI')).getByRole('button', { name: '编辑' }));
    let form = await within(modelSection).findByRole('form', { name: '编辑模型配置' });

    await user.selectOptions(within(form).getByLabelText('服务商模板'), 'deepseek');
    expect(within(form).getByText(/需重新填写 API Key/)).toBeInTheDocument();
    expect(within(form).getByLabelText('API Key')).toHaveValue('');
    await user.click(within(form).getByRole('button', { name: '保存配置' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent(
      '修改服务商或 Base URL 后，请重新填写 API Key'
    );
    expect(within(modelSection).getByRole('form', { name: '编辑模型配置' })).toBeInTheDocument();
    expect((await harness.api.getSnapshot()).modelConfigs[0]).toMatchObject({
      providerTemplateId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      hasApiKey: true
    });
    expect(await harness.credentialStore.getSecret(account)).toBe(oldSecret);

    await user.click(within(form).getByRole('button', { name: '测试连接' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent(
      '修改服务商或 Base URL 后，请重新填写 API Key 再测试连接'
    );

    await user.selectOptions(within(form).getByLabelText('服务商模板'), 'ollama');
    expect(within(form).getByText(/保存将移除已保存的 API Key/)).toBeInTheDocument();
    await user.click(within(form).getByRole('button', { name: '保存配置' }));
    await waitFor(() =>
      expect(within(modelSection).queryByRole('form', { name: '编辑模型配置' })).not.toBeInTheDocument()
    );
    expect(await within(modelSection).findByRole('status')).toHaveTextContent('模型配置已更新');
    const updatedItem = getModelItem(modelSection, 'OpenAI');
    expect(within(updatedItem).getByText('未设置 API Key')).toBeInTheDocument();
    expect(within(updatedItem).queryByText('API Key 已保存（不回显）')).not.toBeInTheDocument();
    expect((await harness.api.getSnapshot()).modelConfigs[0]).toMatchObject({
      providerTemplateId: 'ollama',
      baseUrl: 'http://localhost:11434/v1',
      hasApiKey: false
    });
    expect(await harness.credentialStore.getSecret(account)).toBeNull();
    expectNoSecretInDom(oldSecret);
    await expectSecretsAbsentFromDataFiles([oldSecret]);
  });

  it('A7：编辑表单可显式勾选清除已保存的 API Key，保存后清理凭据且不回显', async () => {
    const user = userEvent.setup();
    const secret = 'sk-clear-key-ui-secret';
    const seeded = await seedModelConfig({
      name: '待清除',
      providerTemplateId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: secret
    });
    const account = modelApiKeyAccount(seeded.id);
    await openProfile(user);
    const modelSection = getModelSettings();
    await user.click(within(getModelItem(modelSection, '待清除')).getByRole('button', { name: '编辑' }));
    const form = await within(modelSection).findByRole('form', { name: '编辑模型配置' });
    const apiKeyInput = within(form).getByLabelText('API Key');
    expect(apiKeyInput).toHaveValue('');
    const clearCheckbox = within(form).getByLabelText('清除已保存的 API Key');
    expect(clearCheckbox).not.toBeChecked();
    await user.click(clearCheckbox);
    expect(clearCheckbox).toBeChecked();
    expect(apiKeyInput).toBeDisabled();
    expect(within(form).getByText('保存后将清除已保存的 API Key（不会回显）。')).toBeInTheDocument();
    expectNoSecretInDom(secret);

    await user.click(within(form).getByRole('button', { name: '保存配置' }));
    await waitFor(() =>
      expect(within(modelSection).queryByRole('form', { name: '编辑模型配置' })).not.toBeInTheDocument()
    );
    expect(await within(modelSection).findByRole('status')).toHaveTextContent('模型配置已更新');
    const item = getModelItem(modelSection, '待清除');
    expect(within(item).getByText('未设置 API Key')).toBeInTheDocument();
    expect((await harness.api.getSnapshot()).modelConfigs[0]!.hasApiKey).toBe(false);
    expect(await harness.credentialStore.getSecret(account)).toBeNull();
    expectNoSecretInDom(secret);
    await expectSecretsAbsentFromDataFiles([secret]);

    await harness.restart();
    expect((await harness.api.getSnapshot()).modelConfigs[0]).toMatchObject({
      id: seeded.id,
      hasApiKey: false
    });
  });

  it('A6：表单说明 https 约束，保存远程 http Base URL 被拒绝且不保存配置/凭据', async () => {
    const user = userEvent.setup();
    const secret = 'sk-remote-http-secret';
    await openProfile(user);
    const modelSection = getModelSettings();
    await user.click(within(modelSection).getByRole('button', { name: '添加模型配置' }));
    const form = await within(modelSection).findByRole('form', { name: '添加模型配置' });
    await user.selectOptions(within(form).getByLabelText('服务商模板'), 'custom');
    await user.type(within(form).getByLabelText('配置名称'), '远程明文');
    const baseUrlInput = within(form).getByLabelText('Base URL');
    await user.type(baseUrlInput, 'http://api.example.com/v1');
    const hint = within(form).getByText(/远程服务必须使用 https/);
    expect(hint).toBeInTheDocument();
    expect(hint).toHaveClass('model-field-hint-warning');
    await user.type(within(form).getByLabelText('模型名'), 'gpt-4o-mini');
    await user.type(within(form).getByLabelText('API Key'), secret);
    await user.click(within(form).getByRole('button', { name: '保存配置' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent(
      '远程 Base URL 必须使用 https 协议'
    );
    expect(within(modelSection).getByRole('form', { name: '添加模型配置' })).toBeInTheDocument();
    expect((await harness.api.getSnapshot()).modelConfigs).toEqual([]);
    expect(harness.credentialStore.entries()).toEqual([]);
    expectNoSecretInVisibleText(secret);
    await user.click(within(form).getByRole('button', { name: '取消' }));
    expect(within(modelSection).queryByRole('form', { name: '添加模型配置' })).not.toBeInTheDocument();
    expectNoSecretInDom(secret);
    await expectSecretsAbsentFromDataFiles([secret]);
  });
});
