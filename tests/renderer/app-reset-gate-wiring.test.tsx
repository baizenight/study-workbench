// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import { createWorkbenchHarness, type WorkbenchHarness } from '../helpers/workbench-harness';

const mockState = vi.hoisted(() => ({
  gates: [] as Array<{ suspended: boolean; suspendCalls: number; resumeCalls: number }>
}));

vi.mock('../../src/renderer/data-reset-gate', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/data-reset-gate')>();
  return {
    ...actual,
    createDataResetGate: () => {
      const real = actual.createDataResetGate();
      const record = {
        get suspended() {
          return real.isSuspended();
        },
        suspendCalls: 0,
        resumeCalls: 0
      };
      mockState.gates.push(record);
      return {
        isSuspended: () => real.isSuspended(),
        suspend: () => {
          record.suspendCalls += 1;
          real.suspend();
        },
        resume: () => {
          record.resumeCalls += 1;
          real.resume();
        }
      };
    }
  };
});

type User = ReturnType<typeof userEvent.setup>;

async function openProfile(user: User): Promise<void> {
  render(<App />);
  await screen.findByRole('heading', { level: 1, name: '主页' });
  await user.click(screen.getByRole('link', { name: '个人' }));
  expect(await screen.findByRole('heading', { level: 1, name: '个人' })).toBeInTheDocument();
}

function dataSection(): HTMLElement {
  return screen.getByRole('region', { name: '数据管理' });
}

describe('App 重置门控接线', () => {
  let harness: WorkbenchHarness;

  beforeEach(async () => {
    mockState.gates = [];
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

  it('resetData 调用前同步挂起当前 gate；失败恢复同一 gate；成功保持旧 gate 挂起并为新 epoch 创建新 gate', async () => {
    const user = userEvent.setup();
    await openProfile(user);
    const section = dataSection();
    await waitFor(() => {
      expect(within(section).getByText(harness.dataRoot)).toBeInTheDocument();
    });
    expect(mockState.gates).toHaveLength(1);
    const initialGate = mockState.gates[0]!;
    expect(initialGate.suspended).toBe(false);

    const originalReset = harness.api.resetData.bind(harness.api);
    const resetSpy = vi
      .spyOn(harness.api, 'resetData')
      .mockImplementationOnce(async () => {
        // 发起重置 IPC 时旧 gate 必须已同步挂起。
        expect(initialGate.suspended).toBe(true);
        expect(initialGate.suspendCalls).toBe(1);
        throw new Error('注入的重置失败');
      })
      .mockImplementationOnce(async () => {
        expect(initialGate.suspended).toBe(true);
        return originalReset();
      });

    await user.click(within(section).getByRole('button', { name: '重置所有数据' }));
    let dialog = await screen.findByRole('dialog', { name: '重置所有数据' });
    await user.click(within(dialog).getByRole('button', { name: '确认重置' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('注入的重置失败');
    expect(resetSpy).toHaveBeenCalledTimes(1);
    // 失败后同一 gate 恢复，未产生新 epoch/gate。
    expect(initialGate.suspended).toBe(false);
    expect(initialGate.resumeCalls).toBe(1);
    expect(mockState.gates).toHaveLength(1);

    await user.click(within(dialog).getByRole('button', { name: '确认重置' }));
    expect(await screen.findByText('数据已重置，已恢复到初始状态')).toBeInTheDocument();
    expect(resetSpy).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    // 成功后旧 gate 永久保持挂起（旧树卸载前不可写），新 epoch 使用新未挂起 gate。
    expect(mockState.gates).toHaveLength(2);
    const nextGate = mockState.gates[1]!;
    expect(initialGate.suspended).toBe(true);
    expect(initialGate.resumeCalls).toBe(1);
    expect(nextGate.suspended).toBe(false);
    expect(nextGate.suspendCalls).toBe(0);
    expect(nextGate.resumeCalls).toBe(0);
  });
});
