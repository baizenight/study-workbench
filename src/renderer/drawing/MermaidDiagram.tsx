import { useEffect, useState } from 'react';
import mermaid, { type InitializeConfig } from 'mermaid';
import { validateDrawingSource } from '../../shared/drawings';
import { describeError } from './describe-error';
import { sanitizeSvgMarkup, svgToDataUrl } from './sanitize';

let mermaidRenderSequence = 0;

type MermaidRenderState =
  | { status: 'loading' }
  | { status: 'ready'; svg: string }
  | { status: 'error'; message: string };

function readDocumentToken(styles: CSSStyleDeclaration, name: string): string {
  return styles.getPropertyValue(name).trim();
}

/** 主题色全部在运行时从 tokens.css 语义令牌读取，源码不保留任何颜色字面量。 */
function buildMermaidConfig(): InitializeConfig {
  const styles =
    typeof window !== 'undefined' && typeof document !== 'undefined'
      ? getComputedStyle(document.documentElement)
      : null;
  const token = (name: string): string => (styles ? readDocumentToken(styles, name) : '');

  const themeVariables: Record<string, string> = {};
  const assign = (key: string, tokenName: string): void => {
    const value = token(tokenName);
    if (value.length > 0) themeVariables[key] = value;
  };

  assign('background', '--color-surface');
  assign('mainBkg', '--color-surface-raised');
  assign('primaryColor', '--color-surface-raised');
  assign('primaryTextColor', '--color-text');
  assign('primaryBorderColor', '--color-accent');
  assign('secondaryColor', '--color-surface');
  assign('tertiaryColor', '--color-surface-hover');
  assign('lineColor', '--color-accent');
  assign('textColor', '--color-text');
  assign('tertiaryTextColor', '--color-text-muted');
  assign('nodeBorder', '--color-accent');
  assign('clusterBkg', '--color-surface');
  assign('clusterBorder', '--color-border-strong');
  assign('edgeLabelBackground', '--color-surface');
  assign('titleColor', '--color-text');

  const fontFamily = token('--font-sans');
  return {
    startOnLoad: false,
    securityLevel: 'strict',
    theme: 'base',
    imageLabels: false,
    ...(fontFamily.length > 0 ? { fontFamily } : {}),
    ...(Object.keys(themeVariables).length > 0 ? { themeVariables } : {})
  };
}

interface MermaidDiagramProps {
  source: string;
  title?: string;
}

export function MermaidDiagram({ source, title }: MermaidDiagramProps): React.JSX.Element {
  const [themeRevision, setThemeRevision] = useState(0);
  const [state, setState] = useState<MermaidRenderState>({ status: 'loading' });

  useEffect(() => {
    if (typeof MutationObserver !== 'function' || typeof document === 'undefined') {
      return undefined;
    }
    const target = document.documentElement;
    const observer = new MutationObserver(() => {
      setThemeRevision((revision) => revision + 1);
    });
    observer.observe(target, {
      attributes: true,
      attributeFilter: ['data-theme', 'class', 'style']
    });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let cancelled = false;
    setState({ status: 'loading' });

    const run = async (): Promise<void> => {
      let normalizedSource: string;
      try {
        normalizedSource = validateDrawingSource('mermaid', source);
      } catch (error) {
        if (!cancelled) setState({ status: 'error', message: describeError(error) });
        return;
      }

      mermaidRenderSequence += 1;
      const renderId = `drawing-mermaid-${mermaidRenderSequence}`;
      try {
        mermaid.initialize(buildMermaidConfig());
        const result = await mermaid.render(renderId, normalizedSource);
        if (cancelled) return;
        const rawSvg = typeof result?.svg === 'string' ? result.svg : '';
        const safeSvg = sanitizeSvgMarkup(rawSvg);
        if (safeSvg === null) {
          setState({ status: 'error', message: '渲染结果未通过 SVG 安全检查' });
          return;
        }
        setState({ status: 'ready', svg: safeSvg });
      } catch (error) {
        if (!cancelled) setState({ status: 'error', message: describeError(error) });
      }
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [source, themeRevision]);

  const resolvedTitle = title?.trim();
  const caption = resolvedTitle ? <div className="drawing-caption">{resolvedTitle}</div> : null;

  if (state.status === 'loading') {
    return (
      <div className="drawing-view drawing-mermaid" data-drawing-view="mermaid">
        {caption}
        <div className="drawing-loading" role="status">
          正在渲染 Mermaid 图…
        </div>
      </div>
    );
  }

  if (state.status === 'error') {
    return (
      <div className="drawing-view drawing-mermaid" data-drawing-view="mermaid">
        {caption}
        <div className="drawing-error" role="alert">
          <p className="drawing-error-title">Mermaid 图渲染失败</p>
          <p className="drawing-error-detail">{state.message}</p>
          <pre className="drawing-error-source">
            <code>{source}</code>
          </pre>
        </div>
      </div>
    );
  }

  return (
    <div className="drawing-view drawing-mermaid" data-drawing-view="mermaid">
      {caption}
      <img
        className="drawing-image drawing-mermaid-image"
        src={svgToDataUrl(state.svg)}
        alt={resolvedTitle ?? 'Mermaid 图'}
        draggable={false}
      />
    </div>
  );
}
