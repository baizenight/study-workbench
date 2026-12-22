import { useEffect, useRef, useState, type RefObject } from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'iframe',
  'object',
  'embed',
  '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"])'
].join(',');

function getFocusableElements(dialog: HTMLElement): HTMLElement[] {
  return Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) =>
      element.tabIndex >= 0 &&
      !element.hasAttribute('disabled') &&
      element.getAttribute('aria-hidden') !== 'true'
  );
}

/**
 * 弹窗焦点管理：打开时记住触发元素并聚焦弹窗内控件，Tab/Shift+Tab 在弹窗内循环，
 * 焦点意外漏到背景时拉回弹窗；卸载时移除监听并恢复原来的焦点。
 * 返回的 ref 需要挂到弹窗根元素（`.modal`）上。
 */
export function useModalFocus<T extends HTMLElement>(): RefObject<T | null> {
  const dialogRef = useRef<T | null>(null);
  const [previousFocus] = useState<HTMLElement | null>(() => {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) return null;
    if (active === document.body || active === document.documentElement) return null;
    return active;
  });

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const focusInitial = (): void => {
      const autoFocusTarget = dialog.querySelector<HTMLElement>('[autofocus]');
      const target =
        autoFocusTarget && !autoFocusTarget.hasAttribute('disabled')
          ? autoFocusTarget
          : getFocusableElements(dialog)[0];
      if (target) {
        target.focus();
      } else {
        dialog.focus();
      }
    };

    if (!dialog.contains(document.activeElement)) {
      focusInitial();
    }

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Tab') return;
      const focusable = getFocusableElements(dialog);
      if (focusable.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      const active = document.activeElement;

      if (active === dialog) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }
      if (!active || !dialog.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }
      if (event.shiftKey) {
        if (active === first) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    const handleFocusIn = (event: FocusEvent): void => {
      const target = event.target;
      if (target instanceof Node && dialog.contains(target)) return;
      const fallback = getFocusableElements(dialog)[0];
      if (fallback) {
        fallback.focus();
      } else {
        dialog.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown, true);
    document.addEventListener('focusin', handleFocusIn, true);

    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
      document.removeEventListener('focusin', handleFocusIn, true);
      if (previousFocus && previousFocus.isConnected) {
        previousFocus.focus();
      }
    };
  }, [previousFocus]);

  return dialogRef;
}
