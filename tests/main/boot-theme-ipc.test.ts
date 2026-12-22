import { describe, expect, it, vi } from 'vitest';
import { registerBootThemeIpc } from '../../src/main/backend/ipc';
import { BOOT_THEME_CHANNEL } from '../../src/shared/contract';
import type { Theme } from '../../src/shared/domain';

type EventListener = (event: { returnValue?: unknown }) => void;

function createFakeEventIpc() {
  const listeners = new Map<string, EventListener>();
  const on = vi.fn((channel: string, listener: EventListener) => {
    listeners.set(channel, listener);
  });
  return {
    ipcMain: { on },
    on,
    trigger(event: { returnValue?: unknown }): void {
      listeners.get(BOOT_THEME_CHANNEL)?.(event);
    }
  };
}

describe('首帧主题同步 IPC', () => {
  it('只在固定通道上监听，并向可信主帧返回当前持久化主题', () => {
    const fake = createFakeEventIpc();
    let theme: Theme = 'light';
    registerBootThemeIpc(fake.ipcMain, () => theme, { isTrustedSender: () => true });

    expect(fake.on).toHaveBeenCalledTimes(1);
    expect(fake.on.mock.calls[0]?.[0]).toBe(BOOT_THEME_CHANNEL);

    const lightEvent: { returnValue?: unknown } = {};
    fake.trigger(lightEvent);
    expect(lightEvent.returnValue).toBe('light');

    theme = 'dark';
    const darkEvent: { returnValue?: unknown } = {};
    fake.trigger(darkEvent);
    expect(darkEvent.returnValue).toBe('dark');
  });

  it('拒绝不受信任来源并且不读取主题', () => {
    const fake = createFakeEventIpc();
    const getTheme = vi.fn<() => Theme>(() => 'light');
    registerBootThemeIpc(fake.ipcMain, getTheme, { isTrustedSender: () => false });

    const event: { returnValue?: unknown } = { returnValue: 'keep-out' };
    fake.trigger(event);

    expect(getTheme).not.toHaveBeenCalled();
    expect(event.returnValue).toBeUndefined();
  });
});
