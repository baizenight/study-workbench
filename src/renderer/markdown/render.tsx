import type { ReactNode } from 'react';
import { isDangerousUrl } from './inline';
import type {
  MarkdownBlockNode,
  MarkdownDocument,
  MarkdownHeadingLevel,
  MarkdownInlineNode,
  MarkdownListItem,
  TableAlignment
} from './types';

function renderInline(nodes: readonly MarkdownInlineNode[], keyPrefix: string): ReactNode[] {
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
            {renderInline(node.children, key)}
          </strong>
        );
      case 'em':
        return (
          <em key={key} className="library-md-em">
            {renderInline(node.children, key)}
          </em>
        );
      case 'math':
        return (
          <span
            key={key}
            className="library-md-math-inline"
            role="math"
            aria-label={`行内公式：${node.value}`}
          >
            {node.value}
          </span>
        );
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
            {renderInline(node.children, key)}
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

function renderListItems(items: readonly MarkdownListItem[], keyPrefix: string): ReactNode[] {
  return items.map((item, index) => {
    const key = `${keyPrefix}-li${index}`;
    return (
      <li key={key}>
        {renderInline(item.children, key)}
        {item.nested.length > 0 ? renderBlocks(item.nested, key) : null}
      </li>
    );
  });
}

function renderBlock(block: MarkdownBlockNode, key: string): ReactNode {
  switch (block.type) {
    case 'heading':
      return renderHeading(block.level, renderInline(block.children, key), key);
    case 'paragraph':
      return (
        <p key={key} className="library-md-paragraph">
          {renderInline(block.children, key)}
        </p>
      );
    case 'code':
      return (
        <pre key={key} className="library-md-code">
          <code className={block.language ? `language-${block.language}` : undefined}>
            {block.value}
          </code>
        </pre>
      );
    case 'math':
      return (
        <div
          key={key}
          className="library-md-math-block"
          role="math"
          aria-label={`块级公式：${block.value}`}
        >
          <span className="library-md-math-text">{block.value}</span>
        </div>
      );
    case 'hr':
      return <hr key={key} className="library-md-hr" />;
    case 'blockquote':
      return (
        <blockquote key={key} className="library-md-blockquote">
          {renderBlocks(block.children, key)}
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
            {renderListItems(block.items, key)}
          </ol>
        );
      }
      return (
        <ul key={key} className="library-md-list">
          {renderListItems(block.items, key)}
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
                    {renderInline(cell, `${key}-th${cellIndex}`)}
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
                      {renderInline(row[cellIndex] ?? [], `${key}-td${rowIndex}-${cellIndex}`)}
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

function renderBlocks(blocks: readonly MarkdownBlockNode[], keyPrefix: string): ReactNode[] {
  return blocks.map((block, index) => renderBlock(block, `${keyPrefix}-b${index}`));
}

export function renderMarkdown(document: MarkdownDocument): React.JSX.Element {
  return (
    <div className="library-digest-markdown">
      {renderBlocks(document.blocks, 'safe-markdown')}
    </div>
  );
}
