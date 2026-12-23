import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import katex from 'katex';
import { drawingKindFromLanguage, type DrawingKind } from '../../shared/drawings';
import { DrawingBlock } from '../drawing';
import { isDangerousUrl } from './inline';
import { MATH_LIMITS, MATH_LIMIT_NOTICES } from './limits';
import type {
  MarkdownBlockNode,
  MarkdownDocument,
  MarkdownHeadingLevel,
  MarkdownInlineNode,
  MarkdownListItem,
  TableAlignment
} from './types';

type MathRejection = 'too-long' | 'budget' | null;
type MathFallbackReason = Exclude<MathRejection, null> | 'render-failed';

export interface RenderMarkdownOptions {
  /** 启用显式绘图代码块（mermaid/svg/function/geometry）；默认关闭以保持普通 Markdown 行为不变。 */
  drawings?: boolean;
  /** 绘图代码块的“保存为产物”回调；提供后绘图块显示保存按钮。 */
  onSaveDrawing?: (kind: DrawingKind, source: string) => void | Promise<void>;
}

interface MathBudget {
  used: number;
  totalChars: number;
}

interface MathFormulaProps {
  value: string;
  displayMode: boolean;
  rejection: MathRejection;
}

const FORMULA_PREVIEW_CHARS = 160;

function createMathBudget(): MathBudget {
  return { used: 0, totalChars: 0 };
}

function reserveMathFormula(budget: MathBudget, value: string): MathRejection {
  if (value.length > MATH_LIMITS.maxFormulaChars) return 'too-long';
  if (
    budget.used >= MATH_LIMITS.maxFormulasPerDocument ||
    budget.totalChars + value.length > MATH_LIMITS.maxTotalFormulaChars
  ) {
    return 'budget';
  }
  budget.used += 1;
  budget.totalChars += value.length;
  return null;
}

function formulaPreview(value: string): string {
  return value.length > FORMULA_PREVIEW_CHARS
    ? `${value.slice(0, FORMULA_PREVIEW_CHARS)}…`
    : value;
}

function fallbackNotice(reason: MathFallbackReason, value: string): string {
  if (reason === 'too-long') return MATH_LIMIT_NOTICES.formulaTooLong(value.length);
  if (reason === 'budget') return MATH_LIMIT_NOTICES.formulaBudget;
  return MATH_LIMIT_NOTICES.renderFailed;
}

/**
 * 本地 KaTeX 公式渲染组件：渲染前由调用方完成长度/文档预算检查；
 * KaTeX 以 trust=false、throwOnError=true 在受控宿主节点内排版，失败时展示可读降级提示。
 */
function MathFormula({ value, displayMode, rejection }: MathFormulaProps): React.JSX.Element {
  const hostRef = useRef<HTMLSpanElement>(null);
  const [renderFailed, setRenderFailed] = useState(false);

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    if (rejection !== null) {
      host.replaceChildren();
      setRenderFailed(false);
      return () => {
        host.replaceChildren();
      };
    }
    try {
      katex.render(value, host, {
        displayMode,
        output: 'html',
        throwOnError: true,
        trust: false,
        strict: 'ignore',
        maxExpand: MATH_LIMITS.maxMacroExpansions,
        maxSize: MATH_LIMITS.maxDelimiterSizeEm
      });
      setRenderFailed(false);
    } catch {
      host.replaceChildren();
      setRenderFailed(true);
    }
    return () => {
      host.replaceChildren();
    };
  }, [displayMode, rejection, value]);

  const fallbackReason: MathFallbackReason | null =
    rejection ?? (renderFailed ? 'render-failed' : null);

  return (
    <>
      <span
        ref={hostRef}
        className="library-md-math-visual"
        aria-hidden="true"
        hidden={fallbackReason !== null}
      />
      {fallbackReason !== null ? (
        <span className="library-md-math-fallback">
          {fallbackNotice(fallbackReason, value)}
          {fallbackReason === 'too-long' ? null : (
            <span className="library-md-math-fallback-source">
              {`原文：${formulaPreview(value)}`}
            </span>
          )}
        </span>
      ) : null}
    </>
  );
}

function renderInline(
  nodes: readonly MarkdownInlineNode[],
  keyPrefix: string,
  budget: MathBudget
): ReactNode[] {
  return nodes.map((node, index) => {
    const key = `${keyPrefix}-i${index}`;
    switch (node.type) {
      case 'text':
        return node.value;
      case 'code':
        return (
          <code key={key} className="library-md-inline-code">
            {node.value}
          </code>
        );
      case 'strong':
        return (
          <strong key={key} className="library-md-strong">
            {renderInline(node.children, key, budget)}
          </strong>
        );
      case 'em':
        return (
          <em key={key} className="library-md-em">
            {renderInline(node.children, key, budget)}
          </em>
        );
      case 'math': {
        const rejection = reserveMathFormula(budget, node.value);
        return (
          <span
            key={key}
            className="library-md-math-inline"
            role="math"
            aria-label={`行内公式：${formulaPreview(node.value)}`}
          >
            <MathFormula value={node.value} displayMode={false} rejection={rejection} />
          </span>
        );
      }
      case 'image': {
        const alt = node.alt.trim();
        const placeholder = alt.length > 0 ? `图片：${alt}` : '图片';
        return (
          <span key={key} className="library-md-image-placeholder">
            {placeholder}
          </span>
        );
      }
      case 'link': {
        const url = node.url.trim();
        const showUrl = url.length > 0 && !isDangerousUrl(url);
        return (
          <span key={key} className="library-md-link-text">
            {renderInline(node.children, key, budget)}
            {showUrl ? (
              <span className="library-md-link-url">{` (${url})`}</span>
            ) : null}
          </span>
        );
      }
      default:
        return null;
    }
  });
}

function renderHeading(
  level: MarkdownHeadingLevel,
  children: ReactNode,
  key: string
): ReactNode {
  switch (level) {
    case 1:
      return (
        <h1 key={key} className="library-md-heading">
          {children}
        </h1>
      );
    case 2:
      return (
        <h2 key={key} className="library-md-heading">
          {children}
        </h2>
      );
    case 3:
      return (
        <h3 key={key} className="library-md-heading">
          {children}
        </h3>
      );
    case 4:
      return (
        <h4 key={key} className="library-md-heading">
          {children}
        </h4>
      );
    case 5:
      return (
        <h5 key={key} className="library-md-heading">
          {children}
        </h5>
      );
    default:
      return (
        <h6 key={key} className="library-md-heading">
          {children}
        </h6>
      );
  }
}

function alignmentClass(alignment: TableAlignment | undefined): string | undefined {
  const resolved = alignment ?? null;
  return resolved === null ? undefined : `library-md-align-${resolved}`;
}

function renderListItems(
  items: readonly MarkdownListItem[],
  keyPrefix: string,
  budget: MathBudget,
  options: RenderMarkdownOptions
): ReactNode[] {
  return items.map((item, index) => {
    const key = `${keyPrefix}-li${index}`;
    return (
      <li key={key}>
        {renderInline(item.children, key, budget)}
        {item.nested.length > 0 ? renderBlocks(item.nested, key, budget, options) : null}
      </li>
    );
  });
}

function renderBlock(
  block: MarkdownBlockNode,
  key: string,
  budget: MathBudget,
  options: RenderMarkdownOptions
): ReactNode {
  switch (block.type) {
    case 'heading':
      return renderHeading(block.level, renderInline(block.children, key, budget), key);
    case 'paragraph':
      return (
        <p key={key} className="library-md-paragraph">
          {renderInline(block.children, key, budget)}
        </p>
      );
    case 'code': {
      const drawingKind = options.drawings ? drawingKindFromLanguage(block.language) : null;
      if (drawingKind) {
        return (
          <DrawingBlock
            key={key}
            kind={drawingKind}
            source={block.value}
            canSave={Boolean(options.onSaveDrawing)}
            {...(options.onSaveDrawing ? { onSave: options.onSaveDrawing } : {})}
          />
        );
      }
      return (
        <pre key={key} className="library-md-code">
          <code className={block.language ? `language-${block.language}` : undefined}>
            {block.value}
          </code>
        </pre>
      );
    }
    case 'math': {
      const rejection = reserveMathFormula(budget, block.value);
      return (
        <div
          key={key}
          className="library-md-math-block"
          role="math"
          aria-label={`块级公式：${formulaPreview(block.value)}`}
        >
          <MathFormula value={block.value} displayMode rejection={rejection} />
        </div>
      );
    }
    case 'hr':
      return <hr key={key} className="library-md-hr" />;
    case 'blockquote':
      return (
        <blockquote key={key} className="library-md-blockquote">
          {renderBlocks(block.children, key, budget, options)}
        </blockquote>
      );
    case 'list':
      if (block.ordered) {
        return (
          <ol
            key={key}
            className="library-md-list"
            start={block.start !== 1 ? block.start : undefined}
          >
            {renderListItems(block.items, key, budget, options)}
          </ol>
        );
      }
      return (
        <ul key={key} className="library-md-list">
          {renderListItems(block.items, key, budget, options)}
        </ul>
      );
    case 'table':
      return (
        <div key={key} className="library-md-table-wrap">
          <table className="library-md-table">
            <thead>
              <tr>
                {block.header.map((cell, cellIndex) => (
                  <th key={cellIndex} className={alignmentClass(block.alignments[cellIndex])}>
                    {renderInline(cell, `${key}-th${cellIndex}`, budget)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {block.header.map((_, cellIndex) => (
                    <td
                      key={cellIndex}
                      className={alignmentClass(block.alignments[cellIndex])}
                    >
                      {renderInline(
                        row[cellIndex] ?? [],
                        `${key}-td${rowIndex}-${cellIndex}`,
                        budget
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case 'notice':
      return (
        <p key={key} className="library-md-limit-notice" role="note">
          {block.message}
        </p>
      );
    default:
      return null;
  }
}

function renderBlocks(
  blocks: readonly MarkdownBlockNode[],
  keyPrefix: string,
  budget: MathBudget,
  options: RenderMarkdownOptions
): ReactNode[] {
  return blocks.map((block, index) =>
    renderBlock(block, `${keyPrefix}-b${index}`, budget, options)
  );
}

export function renderMarkdown(
  document: MarkdownDocument,
  options: RenderMarkdownOptions = {}
): React.JSX.Element {
  const budget = createMathBudget();
  return (
    <div className="library-digest-markdown">
      {renderBlocks(document.blocks, 'safe-markdown', budget, options)}
    </div>
  );
}
