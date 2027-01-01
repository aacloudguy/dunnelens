import { cx } from '../ui/cx';

export interface LockupProps {
  /** sm: the toolbar band. lg: the start page. */
  size?: 'sm' | 'lg';
  /** Shows the one-line purpose under the byline (start page). */
  purpose?: boolean;
  className?: string;
}

/** The one line that says what DunneLens is for. */
export const PURPOSE = 'Get the gist fast, then dive deep.';

/**
 * The DunneCorp lockup (UI standard section 1): the product name over a small "BY DUNNECORP"
 * byline. The upper case is written here, not produced by CSS text-transform.
 */
export function Lockup({ size = 'sm', purpose = false, className }: LockupProps) {
  return (
    <span className={cx('lockup', className)} data-size={size}>
      <span className="lockup-name">DunneLens</span>
      <span className="lockup-by" aria-label="by DunneCorp">BY DUNNECORP</span>
      {purpose ? <span className="lockup-purpose">{PURPOSE}</span> : null}
    </span>
  );
}
