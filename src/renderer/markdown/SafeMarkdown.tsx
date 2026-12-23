import { useMemo } from 'react';
import type { DrawingKind } from '../../shared/drawings';
import { parseMarkdown } from './parser';
import { renderMarkdown } from './render';
import type { MarkdownDocument } from './types';

export interface SafeMarkdownProps {
  markdown?: string;
  parsedDocument?: MarkdownDocument;
  /** 启用 mermaid/svg/function/geometry 绘图代码块渲染（仅聊天与产物查看启用）。 */
  drawings?: boolean;
  onSaveDrawing?: (kind: DrawingKind, source: string) => void | Promise<void>;
}

export function SafeMarkdown({
  markdown = '',
  parsedDocument,
  drawings = false,
  onSaveDrawing
}: SafeMarkdownProps): React.JSX.Element {
  const document = useMemo(
    () => parsedDocument ?? parseMarkdown(markdown),
    [parsedDocument, markdown]
  );
  return useMemo(
    () => renderMarkdown(document, { drawings, ...(onSaveDrawing ? { onSaveDrawing } : {}) }),
    [document, drawings, onSaveDrawing]
  );
}
