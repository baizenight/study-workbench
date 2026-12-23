import { useEffect, useState } from 'react';
import type { DrawingKind } from '../../shared/drawings';
import { FunctionGraphView } from './FunctionGraphView';
import { GeometryFigureView } from './GeometryFigureView';
import { MermaidDiagram } from './MermaidDiagram';
import { SvgDiagram } from './SvgDiagram';
import { getUserFacingErrorMessage } from '../error-message';

const KIND_LABELS: Record<DrawingKind, string> = {
  mermaid: 'Mermaid 图',
  svg: 'SVG 图',
  function: '函数图',
  geometry: '几何图'
};

export interface DrawingViewProps {
  kind: DrawingKind;
  source: string;
}

export function DrawingView({ kind, source }: DrawingViewProps): React.JSX.Element {
  switch (kind) {
    case 'mermaid':
      return <MermaidDiagram source={source} />;
    case 'svg':
      return <SvgDiagram source={source} />;
    case 'function':
      return <FunctionGraphView source={source} />;
    case 'geometry':
      return <GeometryFigureView source={source} />;
    default:
      return (
        <div className="drawing-view" data-drawing-view="unknown">
          <div className="drawing-error" role="alert">
            <p className="drawing-error-title">不支持的绘图类型</p>
            <pre className="drawing-error-source">
              <code>{source}</code>
            </pre>
          </div>
        </div>
      );
  }
}

export interface DrawingBlockProps {
  kind: DrawingKind;
  source: string;
  title?: string;
  canSave?: boolean;
  onSave?: (kind: DrawingKind, source: string) => Promise<void> | void;
}

type SaveState = 'idle' | 'saving' | 'saved' | 'error';

export function DrawingBlock({
  kind,
  source,
  title,
  canSave = false,
  onSave
}: DrawingBlockProps): React.JSX.Element {
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    setSaveState('idle');
    setSaveError(null);
  }, [kind, source]);

  const showSave = canSave && typeof onSave === 'function';
  const kindLabel = KIND_LABELS[kind] ?? '绘图';

  const handleSave = async (): Promise<void> => {
    if (!onSave || saveState === 'saving') return;
    setSaveState('saving');
    setSaveError(null);
    try {
      await onSave(kind, source);
      setSaveState('saved');
    } catch (error) {
      setSaveState('error');
      setSaveError(getUserFacingErrorMessage(error, '保存产物文件失败'));
    }
  };

  return (
    <figure className="drawing-block" data-drawing-kind={kind}>
      <figcaption className="drawing-block-header">
        <div className="drawing-block-heading">
          <span className="drawing-kind-badge">{kindLabel}</span>
          {title ? <span className="drawing-block-title">{title}</span> : null}
        </div>
        {showSave ? (
          <div className="drawing-block-actions">
            <button
              type="button"
              className="drawing-save-button"
              onClick={() => {
                void handleSave();
              }}
              disabled={saveState === 'saving'}
            >
              保存为产物
            </button>
            {saveState === 'saving' ? (
              <span className="drawing-save-status" role="status">
                保存中…
              </span>
            ) : null}
            {saveState === 'saved' ? (
              <span className="drawing-save-status" role="status">
                已保存为产物
              </span>
            ) : null}
            {saveState === 'error' && saveError ? (
              <span className="drawing-save-error" role="alert">
                保存失败：{saveError}
              </span>
            ) : null}
          </div>
        ) : null}
      </figcaption>
      <div className="drawing-block-body">
        <DrawingView kind={kind} source={source} />
      </div>
    </figure>
  );
}
