import { Icon } from './Icon';

export type BrandMarkSize = 'sm' | 'md' | 'lg';

const BRAND_MARK_ICON_SIZE: Record<BrandMarkSize, number> = {
  sm: 14,
  md: 18,
  lg: 22
};

interface BrandMarkProps {
  size?: BrandMarkSize;
  className?: string;
}

export function BrandMark({ size = 'md', className = '' }: BrandMarkProps): React.JSX.Element {
  const classes = ['brand-mark', `brand-mark-${size}`, className].filter(Boolean).join(' ');

  return (
    <span className={classes} aria-hidden="true">
      <Icon name="sparkle" size={BRAND_MARK_ICON_SIZE[size]} />
    </span>
  );
}
