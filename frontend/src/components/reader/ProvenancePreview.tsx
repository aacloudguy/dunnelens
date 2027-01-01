import React, { useEffect, useRef, useState, useLayoutEffect, useMemo } from 'react';
import { Info, NoProvenance, Provenance, SourceText, X } from '@/components/ui/icons';
import { ParagraphAttribution, ProvenanceChunk } from '../../types/domain';
import { Badge, Button, IconButton } from '../ui';
import { TitleText } from '../shared/TitleText';
import { plainTitle } from '../../lib/titleText';

export interface ProvenancePreviewProps {
  paragraph_index?: number;
  paragraphIndex?: number;
  provenanceRow?: ParagraphAttribution | null;
  chunk?: ProvenanceChunk | null;
  chunkIds?: string[];
  chunks?: Record<string, ProvenanceChunk>;
  anchorRef?: React.RefObject<HTMLElement> | HTMLElement | null;
  onNavigate: (chunkId: string, chapterId?: string | null) => void;
  onClose: () => void;
}

function cleanExcerpt(raw?: string | null): string {
  if (!raw) return '';
  // Section markers can sit anywhere in a passage that spans a heading, not only at its start.
  const stripped = raw.replace(/\[Section:[^\]]*\]/gi, ' ').replace(/\s+/g, ' ').trim();
  if (stripped.length > 150 && !stripped.endsWith('…')) {
    return stripped.slice(0, 150).trimEnd() + '…';
  }
  return stripped;
}

export function ProvenancePreview({
  paragraph_index,
  paragraphIndex,
  provenanceRow,
  chunk,
  chunkIds,
  chunks,
  anchorRef,
  onNavigate,
  onClose,
}: ProvenancePreviewProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const pIdx = paragraph_index ?? paragraphIndex ?? 0;
  void pIdx;

  const [positionStyle, setPositionStyle] = useState<React.CSSProperties>({});

  // Resolve list of chunk IDs to display
  const resolvedChunkIds: string[] = useMemo(() => {
    if (Array.isArray(chunkIds) && chunkIds.length > 0) {
      return chunkIds;
    }
    if (chunk?.id) {
      return [chunk.id];
    }
    if (Array.isArray(provenanceRow?.source_chunk_ids) && provenanceRow.source_chunk_ids.length > 0) {
      return provenanceRow.source_chunk_ids;
    }
    return [];
  }, [chunkIds, chunk, provenanceRow]);

  // Close on Click Outside & Escape
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    const handleClickOutside = (e: MouseEvent) => {
      const chipEl = anchorRef instanceof HTMLElement ? anchorRef : anchorRef?.current;
      if (chipEl && chipEl.contains(e.target as Node)) {
        return;
      }
      if (cardRef.current && !cardRef.current.contains(e.target as Node)) {
        onClose();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [onClose, anchorRef]);

  // Compute position directly below the anchor chip
  useLayoutEffect(() => {
    const chipEl = anchorRef instanceof HTMLElement ? anchorRef : anchorRef?.current;
    if (!chipEl) return;

    const updatePosition = () => {
      const rect = chipEl.getBoundingClientRect();
      const viewportWidth = window.innerWidth;
      const viewportHeight = window.innerHeight;
      // Sizes in rem so the card follows the app text size; the anchor rect is in CSS pixels.
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const gutter = rem;
      const cardWidth = Math.min((resolvedChunkIds.length > 1 ? 25 : 24) * rem, viewportWidth - 2 * gutter);

      const isRightHalf = rect.left + rect.width / 2 > viewportWidth / 2;
      const top = rect.bottom + rem / 2;

      const style: React.CSSProperties = {
        position: 'fixed',
        top: `${top}px`,
        width: `${cardWidth}px`,
        maxWidth: 'calc(100vw - 2rem)',
        zIndex: 50,
      };

      if (isRightHalf) {
        // Align right edge of card to right edge of chip
        const rightDist = viewportWidth - rect.right;
        const clampedRight = Math.max(gutter, Math.min(rightDist, viewportWidth - cardWidth - gutter));
        style.right = `${clampedRight}px`;
      } else {
        // Align left edge of card to left edge of chip
        const clampedLeft = Math.max(gutter, Math.min(rect.left, viewportWidth - cardWidth - gutter));
        style.left = `${clampedLeft}px`;
      }

      // If card overflows viewport bottom, flip above chip if vertical space permits
      if (top + 17.5 * rem > viewportHeight && rect.top > 19 * rem) {
        delete style.top;
        style.bottom = `${viewportHeight - rect.top + rem / 2}px`;
      }

      setPositionStyle(style);
    };

    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [anchorRef, resolvedChunkIds.length]);

  const isUngrounded =
    provenanceRow?.grounded === false || provenanceRow?.method === 'ungrounded';

  const isWeak =
    !isUngrounded &&
    Boolean(
      provenanceRow?.method === 'b_arbitrated' ||
      provenanceRow?.method === 'b_weak_c' ||
      provenanceRow?.method?.startsWith('b_')
    );

  const isMultiSource = resolvedChunkIds.length > 1;

  const chunkBody = (cid: string, framed: boolean) => {
    const c = chunks?.[cid] || (cid === chunk?.id ? chunk : null);
    const heading = c?.section_heading;
    const page = c?.source_page;
    const excerpt = cleanExcerpt(c?.excerpt);
    const hasPage = page !== null && page !== undefined;
    const shared = c?.chapters && c.chapters.length > 1 ? c.chapters : null;
    if (shared) {
      // Short chapters (poems) share this passage, and it is filed under only one of them: name
      // each, with its own link, rather than quote the first as if it were the source.
      return (
        <div key={cid} className={framed ? 'p-3 rounded-lg border border-line bg-subtle space-y-2' : 'space-y-2'}>
          <p className="m-0 text-caption text-ink-muted">
            This passage covers {shared.length} chapters{hasPage ? `, from page ${page}` : ''}. The source is in one or more of them.
          </p>
          {/* Not ul/li: the card sits inside the Reader's text, whose list styles would apply. */}
          <div role="list" className={`divide-y divide-line ${framed ? '' : 'max-h-[18rem] overflow-y-auto pe-1'}`}>
            {shared.map((ch) => {
              const name = ch.title ?? ch.firstLine ?? 'Untitled';
              return (
                <div key={ch.id} role="listitem" className="py-2 space-y-1">
                  <p className="m-0 text-ui-sm text-ink">
                    <span className="text-ink-muted">{ch.title ? 'Title: ' : 'First line: '}</span>
                    <span className="font-reading"><TitleText title={name} /></span>
                  </p>
                  <div className="flex justify-end">
                    <Button
                      variant="quiet"
                      size="sm"
                      icon={SourceText}
                      aria-label={`Open in original text: ${plainTitle(name)}`}
                      onClick={() => onNavigate(cid, ch.id)}
                    >
                      Open in original text
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      );
    }
    return (
      <div key={cid} className={framed ? 'p-3 rounded-lg border border-line bg-subtle space-y-2' : 'space-y-2'}>
        {(Boolean(heading) || hasPage) && (
          <div className="flex items-baseline justify-between gap-2 text-caption text-ink-muted">
            <span className="truncate font-semibold text-ink" title={heading ? plainTitle(heading) : undefined}>
              <TitleText title={heading || 'Source passage'} />
            </span>
            {hasPage && <span className="shrink-0 tabular-nums">Page {page}</span>}
          </div>
        )}
        {excerpt ? (
          <blockquote className="m-0 border-s-2 border-line-strong ps-3 font-reading text-ui-sm leading-relaxed text-ink">
            &ldquo;{excerpt}&rdquo;
          </blockquote>
        ) : (
          <p className="m-0 text-caption text-ink-muted">No excerpt is stored for this passage.</p>
        )}
        <div className="flex justify-end">
          <Button variant="quiet" size="sm" icon={SourceText} onClick={() => onNavigate(cid, c?.chapter_id)}>
            Open in original text
          </Button>
        </div>
      </div>
    );
  };

  const HeadIcon = isUngrounded ? NoProvenance : Provenance;
  const headText = isUngrounded
    ? 'No source paragraph'
    : isMultiSource
    ? `From the original text: ${resolvedChunkIds.length} passages`
    : 'From the original text';

  return (
    <div
      ref={cardRef}
      role="dialog"
      aria-label={headText}
      style={anchorRef ? positionStyle : undefined}
      className={
        anchorRef
          ? 'fixed z-50 bg-surface border border-line-strong shadow-lg rounded-xl p-4 text-start font-ui'
          : 'absolute end-0 top-full mt-2 z-30 w-80 sm:w-96 max-w-[calc(100vw-2rem)] bg-surface border border-line-strong shadow-lg rounded-xl p-4 text-start font-ui'
      }
    >
      <div className="flex items-center justify-between gap-2 pb-2 mb-3 border-b border-line">
        <div className="flex items-center gap-1.5 text-ui-sm font-bold text-ink">
          <HeadIcon className="w-5 h-5 text-ink-muted" aria-hidden="true" />
          <span>{headText}</span>
        </div>
        <IconButton icon={X} size="sm" label="Close" onClick={onClose} />
      </div>

      {isUngrounded ? (
        <p className="m-0 text-caption text-ink-muted">
          {provenanceRow?.method === 'unverified'
            ? 'Candidate passages were found in the original, but none was verified as the source of this passage.'
            : 'This passage of the Lens Reading could not be traced to a paragraph of the original text.'}
        </p>
      ) : (
        <>
          {isWeak && (
            <Badge tone="neutral" icon={Info} className="mb-3">
              Matched from nearby passages as well
            </Badge>
          )}
          {resolvedChunkIds.length === 0 ? (
            <p className="m-0 text-caption text-ink-muted">
              The source details for this passage are not available.
            </p>
          ) : isMultiSource ? (
            <div className="space-y-2.5 max-h-[22.5rem] overflow-y-auto pe-1">
              {resolvedChunkIds.map((cid) => chunkBody(cid, true))}
            </div>
          ) : (
            chunkBody(resolvedChunkIds[0], false)
          )}
        </>
      )}
    </div>
  );
}
