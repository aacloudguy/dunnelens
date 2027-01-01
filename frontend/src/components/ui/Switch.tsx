import React, { forwardRef } from 'react';
import { cx } from './cx';

export interface SwitchProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'onChange' | 'children'> {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  /** Visible label. Without one, pass aria-label. */
  label?: React.ReactNode;
  /** Put the label before the track (settings rows) instead of after it. */
  labelFirst?: boolean;
}

/** An on/off setting that applies immediately (role="switch"). */
export const Switch = forwardRef<HTMLButtonElement, SwitchProps>(function Switch(
  { checked, onCheckedChange, label, labelFirst, className, disabled, onClick, ...rest },
  ref,
) {
  const text = label ? <span className="text-ui">{label}</span> : null;
  return (
    <button
      ref={ref}
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      className={cx('ui-switch', className)}
      onClick={(e) => {
        onClick?.(e);
        if (!e.defaultPrevented) onCheckedChange(!checked);
      }}
      {...rest}
    >
      {labelFirst ? text : null}
      <span className="ui-switch-track" aria-hidden="true">
        <span className="ui-switch-knob" />
      </span>
      {labelFirst ? null : text}
    </button>
  );
});
