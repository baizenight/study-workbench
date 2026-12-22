// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { copyTextToClipboard } from '../../src/renderer/clipboard';

describe('copyTextToClipboard 回退路径', () => {
  let previousClipboard: PropertyDescriptor | undefined;
  let previousExecCommand: PropertyDescriptor | undefined;

  beforeEach(() => {
    previousClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    previousExecCommand = Object.getOwnPropertyDescriptor(document, 'execCommand');
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: undefined
    });
  });

  afterEach(() => {
    if (previousClipboard) {
      Object.defineProperty(navigator, 'clipboard', previousClipboard);
    } else {
      Reflect.deleteProperty(navigator, 'clipboard');
    }
    if (previousExecCommand) {
      Object.defineProperty(document, 'execCommand', previousExecCommand);
    } else {
      Reflect.deleteProperty(document, 'execCommand');
    }
    document.body.innerHTML = '';
  });

  it('execCommand 抛异常时清理临时 textarea、恢复焦点并返回 false', async () => {
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      writable: true,
      value: vi.fn(() => {
        throw new Error('execCommand 失败');
      })
    });
    const trigger = document.createElement('button');
    trigger.textContent = '复制按钮';
    document.body.appendChild(trigger);
    trigger.focus();
    expect(trigger).toHaveFocus();

    const result = await copyTextToClipboard('需要复制的文本');

    expect(result).toBe(false);
    expect(document.querySelector('textarea')).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it('textarea.select 抛异常时同样清理临时 textarea、恢复焦点且不向外抛出', async () => {
    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      writable: true,
      value: execCommand
    });
    const selectSpy = vi.spyOn(HTMLTextAreaElement.prototype, 'select').mockImplementation(() => {
      throw new Error('select 失败');
    });
    const trigger = document.createElement('button');
    trigger.textContent = '复制按钮';
    document.body.appendChild(trigger);
    trigger.focus();

    try {
      await expect(copyTextToClipboard('内容')).resolves.toBe(false);
      expect(execCommand).not.toHaveBeenCalled();
      expect(document.querySelector('textarea')).toBeNull();
      expect(trigger).toHaveFocus();
    } finally {
      selectSpy.mockRestore();
    }
  });

  it('回退路径成功后清理 textarea 并恢复原焦点与原选区', async () => {
    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      writable: true,
      value: execCommand
    });
    const holder = document.createElement('div');
    holder.tabIndex = -1;
    holder.textContent = '原有选区文本';
    document.body.appendChild(holder);
    holder.focus();
    const textNode = holder.firstChild!;
    const range = document.createRange();
    range.setStart(textNode, 0);
    range.setEnd(textNode, 2);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    expect(selection.toString()).toBe('原有');
    expect(holder).toHaveFocus();

    const result = await copyTextToClipboard('复制内容');

    expect(result).toBe(true);
    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(document.querySelector('textarea')).toBeNull();
    expect(holder).toHaveFocus();
    expect(window.getSelection()?.toString()).toBe('原有');
  });

  it('回退路径恢复输入框原焦点与原选区', async () => {
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      writable: true,
      value: vi.fn(() => true)
    });
    const input = document.createElement('input');
    input.value = 'abcdef';
    document.body.appendChild(input);
    input.focus();
    input.setSelectionRange(1, 4);

    await expect(copyTextToClipboard('复制内容')).resolves.toBe(true);

    expect(document.querySelector('textarea')).toBeNull();
    expect(input).toHaveFocus();
    expect(input.selectionStart).toBe(1);
    expect(input.selectionEnd).toBe(4);
  });
});
