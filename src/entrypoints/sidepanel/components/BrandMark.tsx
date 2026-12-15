import { cn } from '../utils';

/** 品牌标记：始终跟随当前 accent（`primary`）着色，避免固定 Logo 与自定义主色冲突。 */
export function BrandMark({ className, iconSize = 15 }: { className?: string; iconSize?: number }) {
  return (
    <span
      data-testid="brand-mark"
      aria-hidden="true"
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-lg bg-primary text-on-primary',
        className ?? 'w-7 h-7',
      )}
    >
      <svg
        width={iconSize}
        height={iconSize}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <rect x="3" y="4" width="18" height="16" rx="3" />
        <path d="M3 9h18" />
        <circle cx="7" cy="6.5" r="0.8" fill="currentColor" stroke="none" />
      </svg>
    </span>
  );
}
