import { useEffect, useRef, useState } from 'react';
import type { WindowControlsApi, WindowState } from '../../shared/contract';
import { BrandMarkGlyph } from './BrandMark';
import { Icon } from './Icon';

export const TITLE_BAR_PRODUCT_NAME = '香香软软小南梁专属可爱学习大集吧';
export const TITLE_BAR_VERSION_LABEL = 'v1.0 · 本地优先';

const MINIMIZE_LABEL = '最小化窗口';
const MAXIMIZE_LABEL = '最大化窗口';
const RESTORE_LABEL = '还原窗口';
const CLOSE_LABEL = '关闭窗口';

type WindowStateLike = Partial<WindowState> | null | undefined;

interface WindowStateFlags {
  maximized: boolean;
  fullscreen: boolean;
}

function toFlags(state: WindowStateLike): WindowStateFlags {
  return {
    maximized: state?.maximized === true,
    fullscreen: state?.fullscreen === true
  };
}

/** 旧测试或预览环境中可能没有注入 windowControls，读取时始终按可缺省处理。 */
function readWindowControls(): WindowControlsApi | undefined {
  if (typeof window === 'undefined') {
    return undefined;
  }
  return window.windowControls as WindowControlsApi | undefined;
}

export function TitleBar(): React.JSX.Element {
  const [maximized, setMaximized] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const mountedRef = useRef(true);
  const filled = maximized || fullscreen;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const controls = readWindowControls();
    if (!controls) {
      return undefined;
    }

    let cancelled = false;
    let unsubscribe: (() => void) | undefined;

    const applyWindowState = (state: WindowStateLike): void => {
      if (cancelled) return;
      const flags = toFlags(state);
      setMaximized(flags.maximized);
      setFullscreen(flags.fullscreen);
    };

    // 先订阅状态变化，再读取初始状态，避免两者之间的窗口状态变化被漏掉。
    if (typeof controls.onStateChanged === 'function') {
      try {
        const returned = controls.onStateChanged((state) => {
          applyWindowState(state);
        });
        if (typeof returned === 'function') {
          unsubscribe = returned;
        }
      } catch {
        unsubscribe = undefined;
      }
    }

    if (typeof controls.getState === 'function') {
      try {
        const initial = controls.getState();
        if (initial && typeof initial.then === 'function') {
          void Promise.resolve(initial)
            .then((state) => {
              applyWindowState(state);
            })
            .catch(() => {});
        }
      } catch {
        // 保持默认的未最大化/非全屏状态。
      }
    }

    return () => {
      cancelled = true;
      if (!unsubscribe) return;
      try {
        unsubscribe();
      } catch {
        // 取消订阅失败不应影响组件卸载。
      }
    };
  }, []);

  useEffect(() => {
    document.documentElement.dataset.windowMaximized = filled ? 'true' : 'false';
    return () => {
      delete document.documentElement.dataset.windowMaximized;
    };
  }, [filled]);

  const handleMinimize = (): void => {
    const controls = readWindowControls();
    if (!controls || typeof controls.minimize !== 'function') return;
    try {
      const pending = controls.minimize();
      if (pending && typeof pending.catch === 'function') {
        void pending.catch(() => {});
      }
    } catch {
      // 窗口控制调用失败时静默忽略。
    }
  };

  const handleToggleMaximize = (): void => {
    const controls = readWindowControls();
    if (!controls || typeof controls.toggleMaximize !== 'function') return;
    try {
      const pending = controls.toggleMaximize();
      if (!pending || typeof pending.then !== 'function') return;
      void Promise.resolve(pending)
        .then((state) => {
          if (!mountedRef.current) return;
          const flags = toFlags(state);
          setMaximized(flags.maximized);
          setFullscreen(flags.fullscreen);
        })
        .catch(() => {});
    } catch {
      // 窗口控制调用失败时静默忽略。
    }
  };

  const handleClose = (): void => {
    const controls = readWindowControls();
    if (!controls || typeof controls.close !== 'function') return;
    try {
      const pending = controls.close();
      if (pending && typeof pending.catch === 'function') {
        void pending.catch(() => {});
      }
    } catch {
      // 窗口控制调用失败时静默忽略。
    }
  };

  const maximizeLabel = filled ? RESTORE_LABEL : MAXIMIZE_LABEL;
  const maximizeIcon = filled ? 'restore' : 'maximize';

  return (
    <header className="title-bar">
      <div className="title-bar-brand">
        <span className="title-bar-brand-icon" aria-hidden="true">
          <BrandMarkGlyph size={14} className="title-bar-brand-mark" />
        </span>
        <span className="title-bar-brand-name">{TITLE_BAR_PRODUCT_NAME}</span>
        <span className="title-bar-brand-version">{TITLE_BAR_VERSION_LABEL}</span>
      </div>
      <div className="title-bar-controls">
        <button
          type="button"
          className="title-bar-control title-bar-control-minimize"
          aria-label={MINIMIZE_LABEL}
          title={MINIMIZE_LABEL}
          onClick={handleMinimize}
        >
          <Icon name="minimize" size={16} />
        </button>
        <button
          type="button"
          className="title-bar-control title-bar-control-maximize"
          aria-label={maximizeLabel}
          title={maximizeLabel}
          onClick={handleToggleMaximize}
        >
          <Icon name={maximizeIcon} size={16} />
        </button>
        <button
          type="button"
          className="title-bar-control title-bar-control-close"
          aria-label={CLOSE_LABEL}
          title={CLOSE_LABEL}
          onClick={handleClose}
        >
          <Icon name="close" size={16} />
        </button>
      </div>
    </header>
  );
}
