export type TableAlignment = 'left' | 'center' | 'right' | null;

export type MarkdownInlineNode =
  | { type: 'text'; value: string }
  | { type: 'code'; value: string }
  | { type: 'strong'; children: MarkdownInlineNode[] }
  | { type: 'em'; children: MarkdownInlineNode[] }
  | { type: 'link'; children: MarkdownInlineNode[]; url: string }
  | { type: 'image'; alt: string }
  | { type: 'math'; value: string };

export type MarkdownHeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;

export interface MarkdownListItem {
  children: MarkdownInlineNode[];
  nested: MarkdownBlockNode[];
}

export type MarkdownBlockNode =
  | { type: 'heading'; level: MarkdownHeadingLevel; children: MarkdownInlineNode[] }
  | { type: 'paragraph'; children: MarkdownInlineNode[] }
  | { type: 'code'; language: string; value: string }
  | { type: 'math'; value: string }
  | { type: 'hr' }
  | { type: 'blockquote'; children: MarkdownBlockNode[] }
  | { type: 'list'; ordered: boolean; start: number; items: MarkdownListItem[] }
  | {
      type: 'table';
      alignments: TableAlignment[];
      header: MarkdownInlineNode[][];
      rows: MarkdownInlineNode[][][];
    }
  | { type: 'notice'; message: string };

export interface MarkdownDocument {
  blocks: MarkdownBlockNode[];
  degraded: boolean;
}
