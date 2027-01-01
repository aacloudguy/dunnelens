import React, { useState, useMemo } from 'react';
import { ChevronDown, ChevronUp } from '@/components/ui/icons';
import { Button, Chip, Tag } from '../ui';

export interface TagCountItem {
  tag: string;
  count?: number;
}

export type TagInput = string | TagCountItem;

export interface ExpandableTagPanelProps {
  tags: TagInput[];
  selectedTags?: string[];
  onToggle?: (tag: string) => void;
  onClear?: () => void;
  interactive?: boolean;
  className?: string;
  collapsedLimit?: number;
}

export const ExpandableTagPanel: React.FC<ExpandableTagPanelProps> = ({
  tags,
  selectedTags = [],
  onToggle,
  onClear,
  interactive = true,
  className = '',
  collapsedLimit = 4,
}) => {
  const [expanded, setExpanded] = useState(false);

  const normalizedTags = useMemo<TagCountItem[]>(() => {
    return tags.map((t) => (typeof t === 'string' ? { tag: t } : t));
  }, [tags]);

  if (normalizedTags.length === 0) {
    return null;
  }

  const hasOverflow = normalizedTags.length > collapsedLimit;
  const isSelected = (tag: string) => selectedTags.includes(tag);

  // In collapsed mode: on mobile (<sm) show collapsedLimit - 1 (e.g. 3), on sm+ show collapsedLimit (e.g. 4)
  const mobileLimit = Math.max(1, collapsedLimit - 1);

  const renderTag = ({ tag, count }: TagCountItem, extraClass = '') =>
    interactive ? (
      <Chip key={tag} pressed={isSelected(tag)} count={count} className={extraClass} onClick={() => onToggle?.(tag)}>
        {tag}
      </Chip>
    ) : (
      <Tag key={tag} count={count} className={extraClass}>
        {tag}
      </Tag>
    );

  const clearButton =
    interactive && selectedTags.length > 0 && onClear ? (
      <Button variant="quiet" size="sm" onClick={onClear}>
        Clear tags
      </Button>
    ) : null;

  return (
    <div className={`space-y-1.5 ${className}`}>
      {expanded ? (
        <div className="flex flex-col gap-2 p-2.5 sm:p-3 rounded-lg bg-subtle border border-line">
          <div className="flex items-center justify-between gap-2">
            <span className="text-caption font-medium text-ink-muted select-none">All tags ({normalizedTags.length})</span>
            <div className="flex items-center gap-1">
              {clearButton}
              <Button variant="quiet" size="sm" trailingIcon={ChevronUp} onClick={() => setExpanded(false)}>
                Show less
              </Button>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">{normalizedTags.map((t) => renderTag(t))}</div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-1.5">
          {interactive && <span className="text-caption text-ink-muted font-medium mr-0.5 shrink-0 select-none">Tags:</span>}
          {normalizedTags
            .slice(0, collapsedLimit)
            // On narrow screens the last collapsed tag is hidden (mobileLimit).
            .map((t, idx) => renderTag(t, idx >= mobileLimit ? 'hidden sm:inline-flex' : ''))}
          {hasOverflow && (
            <Chip dashed aria-label={`See all ${normalizedTags.length} tags`} onClick={() => setExpanded(true)}>
              See all ({normalizedTags.length})
              <ChevronDown aria-hidden="true" />
            </Chip>
          )}
          {clearButton}
        </div>
      )}
    </div>
  );
};
