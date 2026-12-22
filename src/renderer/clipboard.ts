interface SavedInputSelection {
  element: HTMLInputElement | HTMLTextAreaElement;
  start: number;
  end: number;
  direction: 'forward' | 'backward' | 'none' | undefined;
}

function saveInputSelection(element: HTMLElement): SavedInputSelection | null {
  if (!(element instanceof HTMLInputElement) && !(element instanceof HTMLTextAreaElement)) {
    return null;
  }
  try {
    const start = element.selectionStart;
    const end = element.selectionEnd;
    if (typeof start !== 'number' || typeof end !== 'number') return null;
    const rawDirection = element.selectionDirection;
    const direction =
      rawDirection === 'forward' || rawDirection === 'backward' || rawDirection === 'none'
        ? rawDirection
        : undefined;
    return { element, start, end, direction };
  } catch {
    return null;
  }
}

/**
 * 优先使用异步剪贴板 API；不可用时退回隐藏 textarea + execCommand。
 * 回退路径无论成功或抛异常都会清理 textarea、恢复焦点与原选区，并返回 false 而不抛出。
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to legacy path.
  }

  const previousFocus =
    document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const previousSelection =
    typeof window.getSelection === 'function' ? window.getSelection() : null;
  const previousRanges: Range[] = [];
  let capturedSelection = false;
  if (previousSelection) {
    try {
      for (let index = 0; index < previousSelection.rangeCount; index += 1) {
        previousRanges.push(previousSelection.getRangeAt(index).cloneRange());
      }
      capturedSelection = true;
    } catch {
      // 无法读取原选区时仍继续复制，只恢复焦点。
    }
  }
  const savedInputSelection = previousFocus ? saveInputSelection(previousFocus) : null;

  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';

  try {
    document.body.appendChild(textarea);
    textarea.select();
    return typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
  } catch {
    return false;
  } finally {
    if (textarea.parentNode) textarea.parentNode.removeChild(textarea);
    try {
      if (previousFocus && previousFocus.isConnected) {
        previousFocus.focus();
      }
    } catch {
      // 焦点恢复失败不影响返回复制结果。
    }
    try {
      if (savedInputSelection && savedInputSelection.element.isConnected) {
        if (savedInputSelection.direction) {
          savedInputSelection.element.setSelectionRange(
            savedInputSelection.start,
            savedInputSelection.end,
            savedInputSelection.direction
          );
        } else {
          savedInputSelection.element.setSelectionRange(
            savedInputSelection.start,
            savedInputSelection.end
          );
        }
      }
    } catch {
      // 输入框原选区无法恢复时忽略。
    }
    try {
      if (previousSelection && capturedSelection) {
        if (previousRanges.length > 0) {
          previousSelection.removeAllRanges();
          for (const range of previousRanges) previousSelection.addRange(range);
        } else if (!savedInputSelection) {
          previousSelection.removeAllRanges();
        }
      }
    } catch {
      // 文档原选区无法恢复时忽略。
    }
  }
}
