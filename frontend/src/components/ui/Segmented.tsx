import React, { useRef } from 'react';
import type { IconComponent } from '@/components/ui/icons';
import { cx } from './cx';

export interface SegmentedOption<T extends string> {
  value: T;
  label: React.ReactNode;
  icon?: IconComponent;
  disabled?: boolean;
  /** Needed when the label is icon-only. */
  ariaLabel?: string;
}

export interface SegmentedProps<T extends string> {
  value: T;
  onChange: (value: T) => void;
  options: ReadonlyArray<SegmentedOption<T>>;
  /** Accessible name of the group. */
  label: string;
  fullWidth?: boolean;
  className?: string;
}

/**
 * Pick one of a few options (role="radiogroup"). One tab stop: arrow keys,
 * Home and End move the selection, as for native radio buttons.
 */
export function Segmented<T extends string>({ value, onChange, options, label, fullWidth, className }: SegmentedProps<T>) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const enabled = options.map((o, i) => (o.disabled ? -1 : i)).filter((i) => i >= 0);

  const move = (from: number, delta: number | 'first' | 'last') => {
    if (enabled.length === 0) return;
    let next: number;
    if (delta === 'first') next = enabled[0];
    else if (delta === 'last') next = enabled[enabled.length - 1];
    else {
      const pos = enabled.indexOf(from);
      next = enabled[(pos + delta + enabled.length) % enabled.length];
    }
    onChange(options[next].value);
    refs.current[next]?.focus();
  };

  const selectedIndex = options.findIndex((o) => o.value === value);
  const tabStop = selectedIndex >= 0 && !options[selectedIndex].disabled ? selectedIndex : enabled[0];

  return (
    <div role="radiogroup" aria-label={label} className={cx('ui-seg', className)} data-full={fullWidth || undefined}>
      {options.map((o, i) => {
        const Icon = o.icon;
        const checked = o.value === value;
        return (
          <button
            key={o.value}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            aria-label={o.ariaLabel}
            tabIndex={i === tabStop ? 0 : -1}
            disabled={o.disabled}
            className="ui-seg-option"
            onClick={() => onChange(o.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); move(i, 1); }
              else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); move(i, -1); }
              else if (e.key === 'Home') { e.preventDefault(); move(i, 'first'); }
              else if (e.key === 'End') { e.preventDefault(); move(i, 'last'); }
            }}
          >
            {Icon ? <Icon aria-hidden="true" strokeWidth={2} /> : null}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
