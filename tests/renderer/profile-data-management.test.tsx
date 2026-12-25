// @vitest-environment jsdom
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import { createWorkbenchHarness, type WorkbenchHarness } from '../helpers/workbench-harness';
import { createTempDir, pathExists, removeTempDir } from '../helpers/temp-dir';

type User = ReturnType<typeof userEvent.setup>;

const SENTINEL_KEY = 'sk-ticket21-RENDERER-SENTINEL-4b2c-DO-NOT-LEAK';

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function openProfile(user: User): Promise<ReturnType<typeof render>> {
  const view = render(<App />);
  await screen.findByRole('heading', { level: 1, name: '主页' });
  await user.click(screen.getByRole('link', { name: '个人' }));
  expect(await screen.findByRole('heading', { level: 1, name: '个人' })).toBeInTheDocument();
  return view;
}

function getDataSection(): HTMLElement {
  return screen.getByRole('region', { name: '数据管理' });
}

async function waitForDataInfo(root: string): Promise<void> {
  await waitFor(() => {
    expect(screen.getByText(root)).toBeInTheDocument();
  });
}

let harness: WorkbenchHarness;
let tempDirs: string[];
let backupDestination: string | null;

beforeEach(async () => {
  tempDirs = [];
  backupDestination = null;
  harness = await createWorkbenchHarness(undefined, {
    backupExportPath: () => backupDestination
  });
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
  for (const dir of tempDirs) {
    await removeTempDir(dir);
  }
  tempDirs = [];
});

async function makeTempDir(): Promise<string> {
  const dir = await createTempDir('study-workbench-renderer-data-');
  tempDirs.push(dir);
  return dir;
}

describe('个人页数据管理', () => {
  it('展示数据目录与工作区存储位置，打开文件夹调用后端固定目录，其它个人页卡片保持存在', async () => {
    const user = userEvent.setup();
    await openProfile(user);
    const section = getDataSection();
    await waitForDataInfo(harness.dataRoot);
    expect(within(section).getByText(path.join(harness.dataRoot, 'workspaces'))).toBeInTheDocument();
    expect(within(section).getByText('数据目录')).toBeInTheDocument();
    expect(within(section).getByText('工作区存储位置')).toBeInTheDocument();

    const openDataButton = within(section).getByRole('button', { name: '打开数据文件夹' });
    await waitFor(() => expect(openDataButton).toBeEnabled());
    await user.click(openDataButton);
    expect(await within(section).findByRole('status')).toHaveTextContent('已打开数据文件夹');
    expect(harness.shellCalls).toEqual([{ action: 'open', path: harness.dataRoot }]);

    const openWorkspaceButton = within(section).getByRole('button', { name: '打开工作区文件夹' });
    await user.click(openWorkspaceButton);
    expect(await within(section).findByText('已打开工作区文件夹')).toBeInTheDocument();
    expect(harness.shellCalls).toEqual([
      { action: 'open', path: harness.dataRoot },
      { action: 'open', path: path.join(harness.dataRoot, 'workspaces') }
    ]);

    // 既有个人页卡片不回归。
    expect(screen.getByRole('region', { name: '个人资料' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: '学习统计' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: '外观' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: '模型设置' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: '关于' })).toBeInTheDocument();
  });

  it('导出备份展示进行中、成功、取消与失败反馈，成功归档不含明文 API Key', async () => {
    const user = userEvent.setup();
    const destinationDir = await makeTempDir();
    const destination = path.join(destinationDir, 'renderer-backup.zip');
    backupDestination = destination;
    await harness.api.createModelConfig({
      name: '渲染层测试模型',
      providerTemplateId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: SENTINEL_KEY
    });
    await openProfile(user);
    const section = getDataSection();
    await waitForDataInfo(harness.dataRoot);

    const exportButton = within(section).getByRole('button', { name: '导出备份' });
    await user.click(exportButton);
    expect(await within(section).findByText(`备份已导出：${destination}`)).toBeInTheDocument();
    expect(await pathExists(destination)).toBe(true);
    const archiveBytes = await fs.readFile(destination);
    expect(archiveBytes.indexOf(Buffer.from(SENTINEL_KEY))).toBe(-1);
    expect(harness.backupExportCalls).toHaveLength(1);

    backupDestination = null;
    await user.click(within(section).getByRole('button', { name: '导出备份' }));
    expect(await within(section).findByText('已取消导出备份')).toBeInTheDocument();
    expect(harness.backupExportCalls).toHaveLength(2);

    // 目标落在数据目录内会被后端拒绝，界面展示可读错误。
    backupDestination = path.join(harness.dataRoot, 'illegal.zip');
    await user.click(within(section).getByRole('button', { name: '导出备份' }));
    const alert = await within(section).findByRole('alert');
    expect(alert).toHaveTextContent('备份文件不能保存到数据目录内');
    expect(await pathExists(backupDestination)).toBe(false);
  });

  it('导出进行中显示进度并禁用重复操作', async () => {
    const user = userEvent.setup();
    const destinationDir = await makeTempDir();
    const destination = path.join(destinationDir, 'slow-backup.zip');
    const gate = deferred<string | null>();
    const holder: { release: (() => void) | null } = { release: null };
    await harness.dispose();
    harness = await createWorkbenchHarness(undefined, {
      backupExportPath: async () => {
        holder.release = () => gate.resolve(destination);
        return gate.promise;
      }
    });
    window.workbench = harness.api;
    await openProfile(user);
    const section = getDataSection();
    await waitForDataInfo(harness.dataRoot);
    const exportButton = within(section).getByRole('button', { name: '导出备份' });
    await user.click(exportButton);
    expect(await within(section).findByText('正在生成备份归档，请稍候…')).toBeInTheDocument();
    expect(within(section).getByRole('button', { name: '正在导出备份…' })).toBeDisabled();
    expect(within(section).getByRole('button', { name: '打开数据文件夹' })).toBeDisabled();
    holder.release?.();
    expect(await within(section).findByText(`备份已导出：${destination}`)).toBeInTheDocument();
    expect(within(section).getByRole('button', { name: '导出备份' })).toBeEnabled();
  });

  it('重置需要二次确认：取消、Esc 与点击遮罩都不调用后端；对话框具备可访问性与焦点陷阱', async () => {
    const user = userEvent.setup();
    await harness.api.updateProfile({ nickname: '重置前昵称' });
    await harness.api.setTheme({ theme: 'light' });
    await openProfile(user);
    const section = getDataSection();
    await waitForDataInfo(harness.dataRoot);
    const resetSpy = vi.spyOn(harness.api, 'resetData');

    const openDialog = async (): Promise<HTMLElement> => {
      await user.click(within(section).getByRole('button', { name: '重置所有数据' }));
      const dialog = await screen.findByRole('dialog', { name: '重置所有数据' });
      return dialog;
    };

    let dialog = await openDialog();
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    const titleId = dialog.getAttribute('aria-labelledby');
    const descriptionId = dialog.getAttribute('aria-describedby');
    expect(titleId && document.getElementById(titleId)?.textContent).toBe('重置所有数据');
    expect(descriptionId && document.getElementById(descriptionId)?.textContent).toContain(
      'API Key 不会被删除'
    );
    const cancelButton = within(dialog).getByRole('button', { name: '取消' });
    const confirmButton = within(dialog).getByRole('button', { name: '确认重置' });
    expect(cancelButton).toHaveFocus();

    // 焦点陷阱：Tab 在对话框内循环。
    await user.tab();
    expect(confirmButton).toHaveFocus();
    await user.tab();
    expect(cancelButton).toHaveFocus();
    await user.tab({ shift: true });
    expect(confirmButton).toHaveFocus();

    await user.click(cancelButton);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(resetSpy).not.toHaveBeenCalled();
    expect((await harness.api.getSnapshot()).profile.nickname).toBe('重置前昵称');

    dialog = await openDialog();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(resetSpy).not.toHaveBeenCalled();

    dialog = await openDialog();
    const backdrop = dialog.parentElement!;
    await user.click(backdrop);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(resetSpy).not.toHaveBeenCalled();
    expect(document.documentElement.dataset.theme).toBe('light');
  });

  it('确认重置后调用后端、刷新全部内存状态与主题并回到初始状态', async () => {
    const user = userEvent.setup();
    await harness.api.updateProfile({ nickname: '重置前昵称' });
    await harness.api.setTheme({ theme: 'light' });
    await harness.api.createModelConfig({
      name: '重置前模型',
      providerTemplateId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: SENTINEL_KEY
    });
    await harness.api.createTodo({ title: '重置前待办', date: '2026-12-24' });
    await harness.api.createWorkspace({ mode: 'exploration', name: '重置前工作区' });
    await openProfile(user);
    const section = getDataSection();
    await waitForDataInfo(harness.dataRoot);
    const resetSpy = vi.spyOn(harness.api, 'resetData');

    await user.click(within(section).getByRole('button', { name: '重置所有数据' }));
    const dialog = await screen.findByRole('dialog', { name: '重置所有数据' });
    await user.click(within(dialog).getByRole('button', { name: '确认重置' }));

    expect(await screen.findByText('数据已重置，已恢复到初始状态')).toBeInTheDocument();
    expect(resetSpy).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => {
      expect(document.documentElement.dataset.theme).toBe('dark');
    });

    // 页面已重新载入初始快照：昵称、模型配置、外观与工作区均回到默认。
    const refreshed = getDataSection();
    expect(within(refreshed).getByText('数据已重置，已恢复到初始状态')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByRole('region', { name: '外观' })).toBeInTheDocument();
    });
    const appearance = screen.getByRole('region', { name: '外观' });
    expect(within(appearance).getByRole('button', { name: '深色' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    const modelSection = screen.getByRole('region', { name: '模型设置' });
    expect(within(modelSection).queryByRole('article', { name: '重置前模型' })).not.toBeInTheDocument();
    const identity = screen.getByRole('region', { name: '个人资料' });
    expect(within(identity).getByRole('textbox')).toHaveValue('');
    expect(screen.queryByText('重置前工作区')).not.toBeInTheDocument();

    const snapshot = await harness.api.getSnapshot();
    expect(snapshot.settings.theme).toBe('dark');
    expect(snapshot.profile.nickname).toBe('');
    expect(snapshot.modelConfigs).toEqual([]);
    expect(snapshot.workspaces.map((workspace) => workspace.name)).toEqual(['默认工作区']);
    expect((await harness.api.getTodos()).items).toEqual([]);
  });

  it('重置进行中禁用对话框操作，失败时保留对话框并展示错误，可再次确认成功', async () => {
    const user = userEvent.setup();
    await openProfile(user);
    const section = getDataSection();
    await waitForDataInfo(harness.dataRoot);
    const originalReset = harness.api.resetData.bind(harness.api);
    const gate = deferred<void>();
    const resetSpy = vi
      .spyOn(harness.api, 'resetData')
      .mockImplementationOnce(async () => {
        await gate.promise;
        return originalReset();
      })
      .mockRejectedValueOnce(new Error('磁盘被占用，无法重置'));

    await user.click(within(section).getByRole('button', { name: '重置所有数据' }));
    let dialog = await screen.findByRole('dialog', { name: '重置所有数据' });
    await user.click(within(dialog).getByRole('button', { name: '确认重置' }));
    expect(within(dialog).getByRole('button', { name: '正在重置…' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: '取消' })).toBeDisabled();
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    gate.resolve();
    expect(await screen.findByText('数据已重置，已恢复到初始状态')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await user.click(within(getDataSection()).getByRole('button', { name: '重置所有数据' }));
    dialog = await screen.findByRole('dialog', { name: '重置所有数据' });
    await user.click(within(dialog).getByRole('button', { name: '确认重置' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('磁盘被占用，无法重置');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: '确认重置' })).toBeEnabled();

    await user.click(within(dialog).getByRole('button', { name: '确认重置' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(resetSpy).toHaveBeenCalledTimes(3);
    expect(await screen.findByText('数据已重置，已恢复到初始状态')).toBeInTheDocument();
  });

  it('数据位置读取失败时显示错误与重试，不再显示“正在读取存储位置”假加载态', async () => {
    const user = userEvent.setup();
    const infoSpy = vi
      .spyOn(harness.api, 'getDataManagementInfo')
      .mockRejectedValue(new Error('存储位置不可读'));
    await openProfile(user);
    const section = getDataSection();

    expect(await within(section).findByRole('alert')).toHaveTextContent('存储位置不可读');
    expect(within(section).queryByText('正在读取存储位置…')).not.toBeInTheDocument();
    expect(within(section).getAllByText('暂无法读取')).toHaveLength(2);

    infoSpy.mockRestore();
    await user.click(within(section).getByRole('button', { name: '重试' }));
    await waitForDataInfo(harness.dataRoot);
    expect(within(section).queryByText('暂无法读取')).not.toBeInTheDocument();
    expect(within(section).queryByText('正在读取存储位置…')).not.toBeInTheDocument();
  });
});
