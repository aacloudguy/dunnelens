import type { IconComponent } from '@/components/ui/icons';
import { cx } from './cx';

export interface RailProps {
  /** The collapsed pane's name, shown rotated (DunneFlow design rule 24: an icon-only rail is a puzzle). */
  label: string;
  icon?: IconComponent;
  onExpand: () => void;
  /** id of the pane this rail stands in for. */
  controls?: string;
  className?: string;
}

/** What a collapsed pane leaves behind: a labelled strip that expands it again. */
export function Rail({ label, icon: Icon, onExpand, controls, className }: RailProps) {
  return (
    <button
      type="button"
      className={cx('ui-rail', className)}
      onClick={onExpand}
      aria-expanded={false}
      aria-controls={controls}
      aria-label={`Show ${label}`}
      title={`Show ${label}`}
    >
      {Icon ? <Icon /> : null}
      <span className="ui-rail-label" aria-hidden="true">{label}</span>
    </button>
  );
}
