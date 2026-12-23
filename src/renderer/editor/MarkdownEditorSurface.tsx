import { useEffect, useRef } from 'react';
import type { EditorView } from '@codemirror/view';
import {
  createMarkdownEditorView,
  syncEditorText
} from './codemirror';

interface MarkdownEditorSurfaceProps {
  value: string;
  ariaLabel: string;
  onChange: (value: string) => void;
  onSave?: () => void;
  /** 视图从隐藏切回显示时要求 CodeMirror 重新测量布局。 */
  remeasureKey?: string | number;
  onReady?: (view: EditorView | null) => void;
}

/**
 * CodeMirror 6 的薄 React 包装：仅首次挂载创建视图，之后同步受控值与回调，
 * 避免每次输入重建编辑器或丢失撤销历史。
 */
export function MarkdownEditorSurface({
  value,
  ariaLabel,
  onChange,
  onSave,
  remeasureKey,
  onReady
}: MarkdownEditorSurfaceProps): React.JSX.Element {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const valueRef = useRef(value);
  const callbacksRef = useRef({ onChange, onSave, onReady });
  valueRef.current = value;
  callbacksRef.current = { onChange, onSave, onReady };

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const view = createMarkdownEditorView(host, {
      doc: valueRef.current,
      ariaLabel,
      onChange: (next) => callbacksRef.current.onChange(next),
      onSave: () => callbacksRef.current.onSave?.()
    });
    viewRef.current = view;
    callbacksRef.current.onReady?.(view);
    return () => {
      callbacksRef.current.onReady?.(null);
      viewRef.current = null;
      view.destroy();
    };
    // 仅首次挂载创建；ariaLabel 通过下方 effect 更新，其余变化由受控同步处理。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (view) syncEditorText(view, value);
  }, [value]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.contentDOM.setAttribute('aria-label', ariaLabel);
  }, [ariaLabel]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.requestMeasure();
  }, [remeasureKey]);

  return <div ref={hostRef} className="markdown-editor-surface" data-testid="markdown-editor-surface" />;
}
