import React from 'react';
import { Link, type LinkProps } from 'react-router-dom';
import { ChevronRight, type IconComponent } from '@/components/ui/icons';
import { cx } from './cx';

interface RowCommon {
  icon?: IconComponent;
  title: React.ReactNode;
  /** One muted line under the title (author, path, counts). */
  meta?: React.ReactNode;
  /** Trailing content before the chevron (a badge, a ratio). */
  end?: React.ReactNode;
  /** Shows the selection fill and inline-start bar, and sets aria-current. */
  selected?: boolean;
  /** Hide the chevron, e.g. for rows that act in place rather than open something. */
  noChevron?: boolean;
  className?: string;
}

export type ListRowProps =
  | (RowCommon & { to: LinkProps['to'] } & Omit<LinkProps, 'to' | 'className' | 'title' | 'children'>)
  | (RowCommon & { to?: undefined } & Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'className' | 'title' | 'children'>);

function Inner({ icon: Icon, title, meta, end, noChevron }: RowCommon) {
  return (
    <>
      {Icon ? <Icon className="ui-row-icon" /> : null}
      <span className="ui-row-main">
        <span className="ui-row-title">{title}</span>
        {meta ? <span className="ui-row-meta">{meta}</span> : null}
      </span>
      {end || !noChevron ? (
        <span className="ui-row-end">
          {end}
          {noChevron ? null : <ChevronRight className="ui-row-chevron" />}
        </span>
      ) : null}
    </>
  );
}

/**
 * Flat row for lists of things that open (DunneCorp UI standard section 5). A router link when
 * `to` is set, otherwise a button. Selection is a fill plus an inline-start bar, never colour alone.
 */
export function ListRow(props: ListRowProps) {
  const { icon, title, meta, end, selected, noChevron, className } = props;
  const inner = <Inner icon={icon} title={title} meta={meta} end={end} noChevron={noChevron} />;
  if (props.to !== undefined) {
    const { icon: _i, title: _t, meta: _m, end: _e, selected: _s, noChevron: _n, className: _c, ...rest } = props;
    return (
      <Link className={cx('ui-row', className)} data-selected={selected || undefined} aria-current={selected ? 'page' : undefined} {...rest}>
        {inner}
      </Link>
    );
  }
  const { icon: _i, title: _t, meta: _m, end: _e, selected: _s, noChevron: _n, className: _c, type = 'button', ...rest } = props;
  return (
    <button type={type} className={cx('ui-row', className)} data-selected={selected || undefined} aria-current={selected ? 'true' : undefined} {...rest}>
      {inner}
    </button>
  );
}
