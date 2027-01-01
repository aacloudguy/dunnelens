import React, { forwardRef } from 'react';

/** Props shared by every icon component. */
export interface IconProps extends Omit<React.SVGProps<SVGSVGElement>, 'ref'> {
  /** Pixel size; omit to size with CSS (e.g. `w-4 h-4`). */
  size?: number | string;
  /** Line weight of a mark. Modelled icons have their own and ignore it. */
  strokeWidth?: number | string;
  /** Accessible name. Without it the icon is decorative (aria-hidden). */
  label?: string;
}

export type IconComponent = React.ForwardRefExoticComponent<IconProps & React.RefAttributes<SVGSVGElement>>;

/** One path of a mark: `s` is stroked, `f` is filled (even-odd). */
export type MarkPart = { readonly s: string } | { readonly f: string };

function make(name: string, look: string, draw?: (strokeWidth: number | string) => React.ReactNode): IconComponent {
  const C = forwardRef<SVGSVGElement, IconProps>(function Glyph(
    { size = 24, strokeWidth = 2, label, className, children, ...rest },
    ref,
  ) {
    const a11y = label
      ? { role: 'img' as const, 'aria-label': label }
      : { 'aria-hidden': rest['aria-hidden'] ?? true };
    return (
      <svg
        ref={ref}
        xmlns="http://www.w3.org/2000/svg"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        focusable="false"
        className={className ? `dl-icon ${look} ${className}` : `dl-icon ${look}`}
        data-icon={name}
        {...rest}
        {...a11y}
      >
        {label ? <title>{label}</title> : null}
        {draw?.(strokeWidth)}
        {children}
      </svg>
    );
  });
  C.displayName = name;
  return C;
}

/**
 * A modelled icon. The element is an empty <svg> whose background is the drawing, so every size rule
 * for icons applies and icons.css can choose the look from the theme and the ground behind it.
 */
export const makeModelled = (name: string): IconComponent => make(name, `dl-modelled dl-i-${name}`);

/** A flat mark in the text colour. */
export const makeMark = (name: string, parts: readonly MarkPart[]): IconComponent =>
  make(name, 'dl-mark', (strokeWidth) => parts.map((p, i) => ('s' in p
    ? <path key={i} d={p.s} stroke="currentColor" strokeWidth={strokeWidth} />
    : <path key={i} d={p.f} fill="currentColor" fillRule="evenodd" />)));
