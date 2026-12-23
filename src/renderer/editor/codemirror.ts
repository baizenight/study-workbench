import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab
} from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import {
  HighlightStyle,
  bracketMatching,
  indentOnInput,
  syntaxHighlighting
} from '@codemirror/language';
import { EditorState, Transaction, type Extension } from '@codemirror/state';
import {
  EditorView,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers
} from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { normalizeMarkdownLineEndings } from '../../shared/markdown-editor';

/**
 * Markdown 编辑区语法高亮：所有颜色引用设计令牌 CSS 变量，自动随亮/暗主题切换。
 */
export const markdownHighlightStyle = HighlightStyle.define([
  { tag: tags.heading1, color: 'var(--color-text)', fontWeight: '700', fontSize: '1.35em' },
  { tag: [tags.heading2, tags.heading3], color: 'var(--color-accent)', fontWeight: '700' },
  { tag: [tags.heading4, tags.heading5, tags.heading6], color: 'var(--color-accent-hover)', fontWeight: '600' },
  { tag: tags.strong, color: 'var(--color-text)', fontWeight: '700' },
  { tag: tags.emphasis, fontStyle: 'italic', color: 'var(--color-text)' },
  { tag: [tags.link, tags.url], color: 'var(--color-accent-pink)' },
  { tag: tags.monospace, color: 'var(--color-success)', fontFamily: 'var(--font-mono)' },
  { tag: tags.quote, color: 'var(--color-text-muted)', fontStyle: 'italic' },
  { tag: [tags.meta, tags.processingInstruction], color: 'var(--color-text-faint)' },
  { tag: tags.list, color: 'var(--color-accent)' }
]);

export interface CreateMarkdownEditorOptions {
  doc: string;
  ariaLabel: string;
  onChange?: (doc: string) => void;
  onSave?: () => void;
  readOnly?: boolean;
}

function buildExtensions(options: CreateMarkdownEditorOptions): Extension[] {
  return [
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightSpecialChars(),
    history(),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    bracketMatching(),
    syntaxHighlighting(markdownHighlightStyle),
    markdown({ base: markdownLanguage }),
    EditorView.lineWrapping,
    keymap.of([
      {
        key: 'Mod-s',
        preventDefault: true,
        run: () => {
          options.onSave?.();
          return true;
        }
      },
      ...defaultKeymap,
      ...historyKeymap,
      indentWithTab
    ]),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) options.onChange?.(update.state.doc.toString());
    }),
    EditorView.contentAttributes.of({
      'aria-label': options.ariaLabel,
      spellcheck: 'false'
    })
  ];
}

export function createMarkdownEditorState(options: CreateMarkdownEditorOptions): EditorState {
  return EditorState.create({
    doc: options.doc,
    extensions: [
      buildExtensions(options),
      EditorState.readOnly.of(options.readOnly === true)
    ]
  });
}

export function createMarkdownEditorView(
  parent: HTMLElement,
  options: CreateMarkdownEditorOptions
): EditorView {
  return new EditorView({
    parent,
    state: createMarkdownEditorState(options)
  });
}

export function readEditorText(view: EditorView): string {
  return view.state.doc.toString();
}

/** 仅在外部受控值（如重新载入磁盘内容）与编辑器不一致时整文档替换，尽量保留光标位置。 */
export function syncEditorText(view: EditorView, value: string): void {
  const normalized = normalizeMarkdownLineEndings(value);
  const current = view.state.doc.toString();
  if (current === normalized) return;
  const anchor = Math.min(view.state.selection.main.head, normalized.length);
  view.dispatch({
    changes: { from: 0, to: current.length, insert: normalized },
    selection: { anchor },
    annotations: Transaction.addToHistory.of(false)
  });
}
