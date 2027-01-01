/**
 * A figure of a PDF, as its page shows it (docs/PDF_IMPORT.md). Its caption is the page's own
 * text and stands beside it as a paragraph; the words inside the drawing can be shown as text.
 */
import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiClient } from '../../api/client';
import { Button } from '../ui/Button';
import type { FigureBlock } from '../../types/domain';

/** The pictures are drawn at 200 dots an inch (sidecar, pdf_figures.py); a page has 96. */
const SHOWN = 96 / 200;

export function OriginalFigure({ block, bookId, caption }: { block: FigureBlock; bookId?: string; caption?: string }) {
  const [asText, setAsText] = React.useState(false);
  const ref = React.useRef<HTMLElement>(null);
  const [isNear, setIsNear] = React.useState(false);
  // A long chapter can have many: each is fetched when it is about to come into view.
  React.useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) setIsNear(true);
    }, { rootMargin: '1200px' });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const { data, isError } = useQuery<{ image: string }>({
    queryKey: ['books', bookId, 'figures', block.image],
    queryFn: () => apiClient(`/api/books/${bookId}/figures/${block.image}`),
    enabled: isNear && Boolean(bookId && block.image),
    staleTime: Infinity,
    gcTime: 60_000,
    retry: 1,
  });

  const words = block.sourceText?.trim();
  const hasPicture = Boolean(block.image) && !isError;
  const label = caption || `Figure on page ${block.sourcePage ?? '?'}`;
  return (
    <figure ref={ref} className="original-figure">
      {hasPicture && (
        <div
          className="original-figure-picture"
          style={{ aspectRatio: `${block.width} / ${block.height}`, width: `min(100%, ${Math.round((block.width ?? 0) * SHOWN)}px)` }}
        >
          {data && <img src={data.image} alt={label} />}
        </div>
      )}
      {!hasPicture && <p className="text-ui-sm text-ink-muted">The picture of this figure is not available. {words ? 'These are the words in it:' : ''}</p>}
      {hasPicture && words && (
        <Button size="sm" variant="quiet" aria-expanded={asText} onClick={() => setAsText((v) => !v)}>
          {asText ? 'Hide the words in the figure' : 'Show the words in the figure'}
        </Button>
      )}
      {words && (asText || !hasPicture) && <div className="canonical-detected-source">{words}</div>}
    </figure>
  );
}
