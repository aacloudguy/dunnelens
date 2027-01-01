import React, { forwardRef } from 'react';
import type { IconComponent } from '@/components/ui/icons';
import { cx } from './cx';

export type ButtonVariant = 'main' | 'outline' | 'quiet' | 'danger';
export type ControlSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  /**
   * Hybrid grammar (DunneCorp UI standard section 5):
   * main: raised, the one primary action in a view. outline: flat with a border, the default.
   * quiet: flat and borderless, for toolbars and secondary text actions. danger: flat, destructive.
   */
  variant?: ButtonVariant;
  size?: ControlSize;
  icon?: IconComponent;
  trailingIcon?: IconComponent;
  /** Shows a spinner, sets aria-busy and blocks clicks; the label stays for screen readers. */
  loading?: boolean;
  fullWidth?: boolean;
  /** Toggle buttons: renders pressed and sets aria-pressed. */
  pressed?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = 'outline',
    size = 'md',
    icon: Icon,
    trailingIcon: TrailingIcon,
    loading = false,
    fullWidth = false,
    pressed,
    type = 'button',
    className,
    disabled,
    children,
    onClick,
    ...rest
  },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cx('ui-btn', className)}
      data-variant={variant}
      data-size={size}
      data-full={fullWidth || undefined}
      data-loading={loading || undefined}
      data-pressed={pressed || undefined}
      aria-pressed={pressed}
      aria-busy={loading || undefined}
      disabled={disabled}
      onClick={loading ? (e) => e.preventDefault() : onClick}
      {...rest}
    >
      {loading ? <span className="ui-spinner" aria-hidden="true" /> : Icon ? <Icon aria-hidden="true" strokeWidth={2} /> : null}
      {children}
      {TrailingIcon && !loading ? <TrailingIcon aria-hidden="true" strokeWidth={2} /> : null}
    </button>
  );
});

export interface IconButtonProps extends Omit<ButtonProps, 'icon' | 'trailingIcon' | 'children' | 'fullWidth'> {
  icon: IconComponent;
  /** Accessible name; also shown as the tooltip. Required: an icon alone has no name. */
  label: string;
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { icon: Icon, label, variant = 'quiet', title, loading, ...rest },
  ref,
) {
  return (
    <Button ref={ref} variant={variant} aria-label={label} title={title ?? label} data-icon-only="true" loading={loading} {...rest}>
      {loading ? null : <Icon aria-hidden="true" strokeWidth={2} />}
    </Button>
  );
});
