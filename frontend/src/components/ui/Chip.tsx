import React, { forwardRef } from 'react';
import { Check } from '@/components/ui/icons';
import { cx } from './cx';

interface ChipCommon {
  /** Shown after the label, muted (a count of matching items). */
  count?: number;
  size?: 'sm' | 'md';
  /** Dashed outline for "show more" style chips. */
  dashed?: boolean;
}

export interface ChipProps extends ChipCommon, Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'type'> {
  /** Toggle chips: renders selected with a check mark and sets aria-pressed. Omit for plain action chips. */
  pressed?: boolean;
}

/** Pill toggle for filters and tags. Selection shows a check mark, not colour alone. */
export const Chip = forwardRef<HTMLButtonElement, ChipProps>(function Chip(
  { pressed, count, size = 'sm', dashed, className, children, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      className={cx('ui-chip', className)}
      data-size={size}
      data-dashed={dashed || undefined}
      aria-pressed={pressed}
      {...rest}
    >
      {pressed ? <Check aria-hidden="true" strokeWidth={3} /> : null}
      {children}
      {typeof count === 'number' ? <span className="ui-chip-count">{count}</span> : null}
    </button>
  );
});

export interface TagProps extends ChipCommon, React.HTMLAttributes<HTMLSpanElement> {}

/** Non-interactive chip (a label shown in the same shape). */
export function Tag({ count, size = 'sm', className, children, ...rest }: TagProps) {
  return (
    <span className={cx('ui-chip', className)} data-size={size} {...rest}>
      {children}
      {typeof count === 'number' ? <span className="ui-chip-count">{count}</span> : null}
    </span>
  );
}
