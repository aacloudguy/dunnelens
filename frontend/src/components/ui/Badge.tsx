import React from 'react';
import { CheckCircle2, Clock, Info, XCircle, type IconComponent } from '@/components/ui/icons';
import { cx } from './cx';

export type BadgeTone = 'neutral' | 'info' | 'ok' | 'warn' | 'err';

const DEFAULT_ICONS: Record<BadgeTone, IconComponent | null> = {
  neutral: null,
  info: Info,
  ok: CheckCircle2,
  warn: Clock,
  err: XCircle,
};

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone;
  /** Overrides the tone's icon; pass null for none. Status tones keep an icon so meaning is not carried by colour alone. */
  icon?: IconComponent | null;
}

export function Badge({ tone = 'neutral', icon, className, children, ...rest }: BadgeProps) {
  const Icon = icon === undefined ? DEFAULT_ICONS[tone] : icon;
  return (
    <span className={cx('ui-badge', className)} data-tone={tone} {...rest}>
      {Icon ? <Icon aria-hidden="true" strokeWidth={2.25} /> : null}
      {children}
    </span>
  );
}

