import React from 'react';
import { isReaderOnly } from '../../lib/shell';
import type { IconComponent } from '@/components/ui/icons';
import { Card } from '../ui';

/** Sections clear the sticky toolbar band when the in-page list scrolls to them. */
export const SECTION_SCROLL_MARGIN = 'scroll-mt-[calc(var(--shell-toolbar-h,0rem)+1rem)]';

export interface SettingsSectionProps {
  /** The category id: its page is `/settings/<id>`, and its heading `<id>-heading` takes focus. */
  id: string;
  icon: IconComponent;
  title: string;
  /** One line under the heading: what the section covers and how it is saved. */
  description?: React.ReactNode;
  /** Content at the end of the heading row (a master switch). */
  end?: React.ReactNode;
  children?: React.ReactNode;
}

/**
 * One Settings section: a flat card with an h2 the section list can jump to. The heading takes
 * focus (tabIndex -1) so keyboard and screen-reader users land where the list sent them.
 */
/** Sections that need the desktop (Node backend, Kokoro, the import pipeline). */
export const DESKTOP_ONLY_SECTIONS = ['language-model', 'imports', 'editing', 'performance', 'sharing', 'models', 'privacy', 'setup'];

export function SettingsSection({ id, icon: Icon, title, description, end, children }: SettingsSectionProps) {
  // The iPad/iPhone reader has no desktop settings to change.
  if (isReaderOnly() && DESKTOP_ONLY_SECTIONS.includes(id)) return null;
  const headingId = `${id}-heading`;
  return (
    <Card as="section" id={id} padding="lg" aria-labelledby={headingId} className={`space-y-5 ${SECTION_SCROLL_MARGIN}`}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h2 id={headingId} tabIndex={-1} className="font-head text-h3 font-bold text-ink flex items-center gap-2">
            <Icon className="w-5 h-5 text-ink-muted shrink-0" />
            {title}
          </h2>
          {description ? <p className="text-caption text-ink-muted mt-1">{description}</p> : null}
        </div>
        {end ? <div className="shrink-0">{end}</div> : null}
      </div>
      {children ? <div className="divide-y divide-line border-t border-line">{children}</div> : null}
    </Card>
  );
}

export interface SettingRowProps {
  label: React.ReactNode;
  /** One line saying what the setting does. */
  description?: React.ReactNode;
  /** Id of the control the label names; omit and use labelId for controls named by aria-labelledby. */
  htmlFor?: string;
  labelId?: string;
  /** The control, at the end of the row (below the text on narrow panes). */
  children?: React.ReactNode;
  /** Full-width content under the row, such as a slider. */
  below?: React.ReactNode;
}

/** A settings row: label, a one-line description, and one control. */
export function SettingRow({ label, description, htmlFor, labelId, children, below }: SettingRowProps) {
  const Label = htmlFor ? 'label' : 'div';
  return (
    <div className="py-4 first:pt-4 last:pb-0 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <div className="min-w-[min(100%,15rem)] flex-1">
          <Label
            {...(htmlFor ? { htmlFor } : {})}
            id={labelId}
            className="block text-ui font-semibold text-ink"
          >
            {label}
          </Label>
          {description ? <p className="text-caption text-ink-muted mt-0.5">{description}</p> : null}
        </div>
        {children ? <div className="max-w-full flex flex-wrap items-center gap-2">{children}</div> : null}
      </div>
      {below}
    </div>
  );
}
