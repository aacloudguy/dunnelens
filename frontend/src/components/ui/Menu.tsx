import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Check, ChevronDown, type IconComponent } from '@/components/ui/icons';
import { Button, type ButtonVariant, type ControlSize } from './Button';
import { cx } from './cx';

/**
 * A menu button (WAI-ARIA menu button pattern), the one dropdown in DunneLens. See docs/UI_PRIMITIVES.md.
 *
 * Keyboard: Enter, Space or ArrowDown opens on the first item, ArrowUp on the last; ArrowUp/Down move
 * (wrapping), Home/End jump, a letter jumps to the next item starting with it, Escape closes and
 * returns focus to the button, Tab closes and moves on. Choosing an item returns focus to the button
 * first, so a dialog the item opens remembers the button as its opener.
 */
export type MenuEntry =
  | {
      kind?: 'item';
      label: string;
      icon?: IconComponent;
      onSelect: () => void;
      /** Shown under the label; say why when the item is disabled. */
      hint?: string;
      disabled?: boolean;
      danger?: boolean;
    }
  | { kind: 'check' | 'radio'; label: string; checked: boolean; onSelect: () => void; hint?: string; disabled?: boolean }
  | { kind: 'separator' };

export interface MenuProps {
  /** Visible label of the button. With iconOnly it is the accessible name only. */
  label: string;
  /** Accessible name of the menu itself; defaults to the label. */
  menuLabel?: string;
  icon?: IconComponent;
  iconOnly?: boolean;
  /** Hide the chevron after the label (icon-only buttons never show one). */
  noChevron?: boolean;
  /** Class for the visible label, e.g. `max-sm:sr-only` to show only the icon on phones. */
  labelClassName?: string;
  variant?: ButtonVariant;
  size?: ControlSize;
  /** Which edge of the button the menu lines up with. */
  align?: 'start' | 'end';
  /** Entries; false, null and undefined are skipped, so conditions can sit inline. */
  items: Array<MenuEntry | false | null | undefined>;
  className?: string;
  title?: string;
  disabled?: boolean;
}

export function Menu({
  label,
  menuLabel,
  icon,
  iconOnly = false,
  noChevron = false,
  labelClassName,
  variant = 'quiet',
  size = 'md',
  align = 'end',
  items,
  className,
  title,
  disabled,
}: MenuProps) {
  const entries = items.filter(Boolean) as MenuEntry[];
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [place, setPlace] = useState<{ up: boolean; shift: number }>({ up: false, shift: 0 });
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const menuId = useId();

  const focusable = entries.map((e, i) => (e.kind === 'separator' ? -1 : i)).filter((i) => i >= 0);

  const close = useCallback((returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) triggerRef.current?.focus();
  }, []);

  const openAt = (which: 'first' | 'last') => {
    if (focusable.length === 0) return;
    setActive(which === 'first' ? focusable[0] : focusable[focusable.length - 1]);
    setOpen(true);
  };

  // Outside click closes without stealing focus from what was clicked.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent | TouchEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('touchstart', onDown);
    };
  }, [open]);

  // Place the menu: below the button unless it would run off the window, and never past either side.
  useLayoutEffect(() => {
    if (!open || !listRef.current || !triggerRef.current) return;
    const t = triggerRef.current.getBoundingClientRect();
    const m = listRef.current.getBoundingClientRect();
    const below = window.innerHeight - t.bottom;
    const up = below < m.height + 8 && t.top > below;
    const margin = 8;
    let shift = 0;
    if (m.left + shift < margin) shift = margin - m.left;
    if (m.right + shift > window.innerWidth - margin) shift = window.innerWidth - margin - m.right;
    setPlace((p) => (p.up === up && p.shift === shift ? p : { up, shift }));
  }, [open]);

  useEffect(() => {
    if (open) itemRefs.current[active]?.focus();
  }, [open, active]);

  useEffect(() => {
    if (!open) setPlace({ up: false, shift: 0 });
  }, [open]);

  const move = (delta: number) => {
    const at = focusable.indexOf(active);
    const next = focusable[(at + delta + focusable.length) % focusable.length];
    setActive(next);
  };

  const choose = (entry: MenuEntry) => {
    if (entry.kind === 'separator' || entry.disabled) return;
    close(true);
    entry.onSelect();
  };

  const onListKey = (e: React.KeyboardEvent) => {
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); move(1); break;
      case 'ArrowUp': e.preventDefault(); move(-1); break;
      case 'Home': e.preventDefault(); setActive(focusable[0]); break;
      case 'End': e.preventDefault(); setActive(focusable[focusable.length - 1]); break;
      case 'Escape': e.preventDefault(); e.stopPropagation(); close(true); break;
      case 'Tab': setOpen(false); break;
      default:
        if (e.key.length === 1 && /\S/.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) {
          const ch = e.key.toLowerCase();
          const at = focusable.indexOf(active);
          const order = [...focusable.slice(at + 1), ...focusable.slice(0, at + 1)];
          const hit = order.find((i) => {
            const en = entries[i];
            return en.kind !== 'separator' && en.label.toLowerCase().startsWith(ch);
          });
          if (hit !== undefined) { e.preventDefault(); setActive(hit); }
        }
    }
  };

  const onTriggerKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); openAt('first'); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); openAt('last'); }
  };

  return (
    <div ref={wrapRef} className={cx('ui-menu-wrap', className)}>
      <Button
        ref={triggerRef}
        variant={variant}
        size={size}
        icon={icon}
        trailingIcon={iconOnly || noChevron ? undefined : ChevronDown}
        title={title ?? (iconOnly ? label : undefined)}
        aria-label={iconOnly ? label : undefined}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        data-icon-only={iconOnly || undefined}
        data-menu-open={open || undefined}
        disabled={disabled}
        onKeyDown={onTriggerKey}
        onClick={() => (open ? close(false) : openAt('first'))}
      >
        {iconOnly ? null : labelClassName ? <span className={labelClassName}>{label}</span> : label}
      </Button>
      {open ? (
        <div
          ref={listRef}
          id={menuId}
          role="menu"
          aria-label={menuLabel ?? label}
          className="ui-menu"
          data-align={align}
          data-up={place.up || undefined}
          style={place.shift ? { transform: `translateX(${place.shift}px)` } : undefined}
          onKeyDown={onListKey}
        >
          {entries.map((entry, i) => {
            if (entry.kind === 'separator') return <div key={`sep-${i}`} role="separator" className="ui-menu-sep" />;
            const isToggle = entry.kind === 'check' || entry.kind === 'radio';
            const Icon = isToggle ? undefined : (entry as { icon?: IconComponent }).icon;
            return (
              <button
                key={`${entry.label}-${i}`}
                ref={(el) => { itemRefs.current[i] = el; }}
                type="button"
                role={entry.kind === 'check' ? 'menuitemcheckbox' : entry.kind === 'radio' ? 'menuitemradio' : 'menuitem'}
                aria-checked={isToggle ? (entry as { checked: boolean }).checked : undefined}
                aria-disabled={entry.disabled || undefined}
                tabIndex={i === active ? 0 : -1}
                className="ui-menu-item"
                data-danger={(!isToggle && (entry as { danger?: boolean }).danger) || undefined}
                onMouseEnter={() => setActive(i)}
                onClick={() => choose(entry)}
              >
                <span className="ui-menu-mark" aria-hidden="true">
                  {isToggle ? ((entry as { checked: boolean }).checked ? <Check strokeWidth={2.5} /> : null) : Icon ? <Icon strokeWidth={2} /> : null}
                </span>
                <span className="ui-menu-text">
                  <span>{entry.label}</span>
                  {entry.hint ? <span className="ui-menu-hint">{entry.hint}</span> : null}
                </span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
