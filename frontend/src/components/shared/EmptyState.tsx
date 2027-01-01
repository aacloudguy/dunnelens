import React from 'react';
import { IconComponent } from '@/components/ui/icons';
import { Button } from '../ui';

export interface EmptyStateProps {
  icon: IconComponent;
  title: string;
  body?: string;
  /** Flat (outline) by default: the view's one raised action usually lives in the band. */
  action?: { label: string; onClick: () => void; icon?: IconComponent; main?: boolean };
  ghostAction?: { label: string; onClick: () => void };
}

/** "A blank view says why it is blank" (DunneFlow design rule 21): title = what, body = why and what next. */

export const EmptyState: React.FC<EmptyStateProps> = ({
  icon: Icon,
  title,
  body,
  action,
  ghostAction,
}) => {
  return (
    <div className="flex flex-col items-center justify-center text-center py-16 px-4 max-w-md mx-auto">
      <Icon className="w-10 h-10 text-ink-muted mb-4" strokeWidth={1.5} />
      <h2 className="text-h3 font-head font-bold text-ink mb-2">{title}</h2>
      {body && <p className="text-ui text-ink-muted mb-5">{body}</p>}
      {(action || ghostAction) && (
        <div className="flex flex-wrap items-center justify-center gap-3 mt-2">
          {action && (
            <Button variant={action.main ? 'main' : 'outline'} icon={action.icon} onClick={action.onClick}>
              {action.label}
            </Button>
          )}
          {ghostAction && (
            <Button variant="quiet" onClick={ghostAction.onClick}>{ghostAction.label}</Button>
          )}
        </div>
      )}
    </div>
  );
};