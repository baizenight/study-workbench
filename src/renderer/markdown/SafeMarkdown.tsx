import { useMemo } from 'react';
import { parseMarkdown } from './parser';
import { renderMarkdown } from './render';
import type { MarkdownDocument } from './types';

export interface SafeMarkdownProps {
  markdown?: string;
  parsedDocument?: MarkdownDocument;
}

export function SafeMarkdown({
  markdown = '',
  parsedDocument
}: SafeMarkdownProps): React.JSX.Element {
  const document = useMemo(
    () => parsedDocument ?? parseMarkdown(markdown),
    [parsedDocument, markdown]
  );
  return useMemo(() => renderMarkdown(document), [document]);
}
