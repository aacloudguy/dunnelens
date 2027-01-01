import React, { forwardRef } from 'react';
import { Link, type LinkProps } from 'react-router-dom';
import { Check } from '@/components/ui/icons';
import { cx } from './cx';

export interface CardProps extends React.HTMLAttributes<HTMLElement> {
  padding?: 'none' | 'sm' | 'md' | 'lg';
  /** Element to render; use 'section' or 'article' when the card has a heading. */
  as?: 'div' | 'section' | 'article' | 'aside' | 'li';
}

/** Flat surface for content you read. Not interactive: use Tile for that. */
export const Card = forwardRef<HTMLElement, CardProps>(function Card({ padding = 'md', as = 'div', className, ...rest }, ref) {
  const Tag = as as React.ElementType;
  return <Tag ref={ref} className={cx('ui-card', className)} data-padding={padding === 'none' ? undefined : padding} {...rest} />;
});

interface TileCommon {
  selected?: boolean;
  className?: string;
  children?: React.ReactNode;
}

export type TileProps =
  | (TileCommon & { to: LinkProps['to'] } & Omit<LinkProps, 'to' | 'className' | 'children'>)
  | (TileCommon & { to?: undefined } & Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'className' | 'children'>);

const SelectedMark = () => (
  <span className="ui-tile-check" aria-hidden="true">
    <Check strokeWidth={3} />
  </span>
);

/** Raised, pressable surface: a router link when `to` is set, otherwise a button. Selected tiles show a check mark. */
export function Tile(props: TileProps) {
  if (props.to !== undefined) {
    const { selected, className, children, ...rest } = props;
    return (
      <Link className={cx('ui-tile', className)} data-selected={selected || undefined} aria-current={selected ? 'page' : undefined} {...rest}>
        {children}
        {selected ? <SelectedMark /> : null}
      </Link>
    );
  }
  const { selected, className, children, type = 'button', ...rest } = props;
  return (
    <button type={type} className={cx('ui-tile', className)} data-selected={selected || undefined} aria-pressed={selected} {...rest}>
      {children}
      {selected ? <SelectedMark /> : null}
    </button>
  );
}
