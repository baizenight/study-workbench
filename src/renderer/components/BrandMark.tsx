export type BrandMarkSize = 'sm' | 'md' | 'lg';

const BRAND_MARK_GLYPH_SIZE: Record<BrandMarkSize, number> = {
  sm: 14,
  md: 18,
  lg: 22
};

interface BrandMarkGlyphProps {
  size?: number;
  className?: string;
}

/**
 * 双星光品牌标记图形：大小两颗四角星芒，填充色跟随 currentColor，
 * 渐变与着色全部交由外层 CSS 类控制（无内联 style 或硬编码颜色）。
 */
export function BrandMarkGlyph({ size = 18, className }: BrandMarkGlyphProps): React.JSX.Element {
  const classes = ['brand-mark-svg', className].filter(Boolean).join(' ');

  return (
    <svg
      className={classes}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      stroke="none"
      aria-hidden="true"
      focusable="false"
    >
      <path
        className="brand-mark-star brand-mark-star-lg"
        d="M9.8 2.8c.7 5 2.7 7 7.7 7.7-5 .7-7 2.7-7.7 7.7-.7-5-2.7-7-7.7-7.7 5-.7 7-2.7 7.7-7.7Z"
      />
      <path
        className="brand-mark-star brand-mark-star-sm"
        d="M17.9 13.1c.4 2.7 1.5 3.8 4.2 4.2-2.7.4-3.8 1.5-4.2 4.2-.4-2.7-1.5-3.8-4.2-4.2 2.7-.4 3.8-1.5 4.2-4.2Z"
      />
    </svg>
  );
}

interface BrandMarkProps {
  size?: BrandMarkSize;
  className?: string;
}

export function BrandMark({ size = 'md', className = '' }: BrandMarkProps): React.JSX.Element {
  const classes = ['brand-mark', `brand-mark-${size}`, className].filter(Boolean).join(' ');

  return (
    <span className={classes} aria-hidden="true">
      <BrandMarkGlyph size={BRAND_MARK_GLYPH_SIZE[size]} />
    </span>
  );
}
