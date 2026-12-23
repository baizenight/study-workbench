import { useMemo } from 'react';
import { validateDrawingSource } from '../../shared/drawings';
import { describeError } from './describe-error';
import { sanitizeSvgMarkup, svgToDataUrl } from './sanitize';

type PreparedSvg = { ok: true; svg: string } | { ok: false; detail: string };

function prepareSvg(source: string): PreparedSvg {
  let normalized: string;
  try {
    normalized = validateDrawingSource('svg', source);
  } catch (error) {
    return { ok: false, detail: describeError(error) };
  }
  const safeSvg = sanitizeSvgMarkup(normalized);
  if (safeSvg === null) {
    return { ok: false, detail: 'SVG 结构无效或包含不受支持的内容' };
  }
  return { ok: true, svg: safeSvg };
}

interface SvgDiagramProps {
  source: string;
  title?: string;
}

export function SvgDiagram({ source, title }: SvgDiagramProps): React.JSX.Element {
  const prepared = useMemo(() => prepareSvg(source), [source]);
  const resolvedTitle = title?.trim();
  const caption = resolvedTitle ? <div className="drawing-caption">{resolvedTitle}</div> : null;

  if (!prepared.ok) {
    return (
      <div className="drawing-view drawing-svg" data-drawing-view="svg">
        {caption}
        <div className="drawing-error" role="alert">
          <p className="drawing-error-title">SVG 图无法安全渲染</p>
          <p className="drawing-error-detail">{prepared.detail}</p>
          <pre className="drawing-error-source">
            <code>{source}</code>
          </pre>
        </div>
      </div>
    );
  }

  return (
    <div className="drawing-view drawing-svg" data-drawing-view="svg">
      {caption}
      <img
        className="drawing-image drawing-svg-image"
        src={svgToDataUrl(prepared.svg)}
        alt={resolvedTitle ?? 'SVG 图'}
        draggable={false}
      />
    </div>
  );
}
