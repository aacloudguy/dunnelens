/**
 * The distilled version of the chapter, left of the Lens Reading, or in its place where there is no
 * room for both (Reader, Distilled). Like ComparePane it is fixed and scrolls by itself: the Lens
 * Reading stays the page. Every fact leads to the Lens sentences it was made from.
 * Placement: pickColumns in lib/compareLayout.ts and `.distilled-*` in styles/shell.css.
 */
import { useEffect, useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { ArrowLeft, Distilled, RotateCw, X } from '@/components/ui/icons';
import { Button, IconButton } from '../ui';
import { useTurnHold } from '../../hooks/useModelActivity';
import { useDistilledChapter, type DistilledFact } from '../../hooks/useDistilled';
import { isOverlayOpen } from '../../lib/overlays';
import { isReaderOnly } from '../../lib/shell';
import { renderInlineText } from './CanonicalBlock';

export interface DistilledPaneProps {
  bookId: string;
  chapterId: string;
  /** It stands in the Lens Reading's place. */
  isInstead: boolean;
  /** Covered by the original text (Compare with the Lens Reading hidden). */
  isCovered: boolean;
  /** The fact last chosen, for coming back to it; null: none in this chapter. */
  chosen: number | null;
  onChoose: (fact: DistilledFact, index: number) => void;
  onClose: () => void;
}

/** The Reader's keys for read aloud: with focus here they are not meant for it. */
const READ_ALOUD_KEYS = [' ', '[', ']'];

export function DistilledPane({ bookId, chapterId, isInstead, isCovered, chosen, onChoose, onClose }: DistilledPaneProps) {
  const { chapter, isError, retry, make, stop, isSending, failed } = useDistilledChapter(bookId, chapterId);
  const hold = useTurnHold();
  const paneRef = useRef<HTMLElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const made = chapter?.distilled ?? null;
  /** The tablet and phone reader shows what the book was sent with; it cannot make one. */
  const readerOnly = isReaderOnly();
  const problem = failed?.message ?? (chapter?.running ? null : chapter?.error);

  // Opened again after a look at the Lens Reading: back at the fact that was chosen.
  const back = useRef(chosen);
  useLayoutEffect(() => {
    const pane = paneRef.current;
    if (pane && !pane.contains(document.activeElement)) pane.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => {
    const fact = made && back.current !== null ? scrollRef.current?.querySelector<HTMLElement>(`[data-fact="${back.current}"]`) : null;
    if (!fact) return;
    back.current = null;
    fact.scrollIntoView({ block: 'center' });
    fact.focus({ preventScroll: true });
  }, [made]);
  const shownChapter = useRef(chapterId);
  useLayoutEffect(() => {
    if (shownChapter.current === chapterId) return;
    shownChapter.current = chapterId;
    back.current = null;
    scrollRef.current?.scrollTo({ top: 0 });
  }, [chapterId]);

  useLayoutEffect(() => {
    paneRef.current?.toggleAttribute('inert', isCovered);
  }, [isCovered]);

  // Scrolling here is not scrolling the Lens Reading: read aloud and Follow must not hear of it.
  useEffect(() => {
    const el = paneRef.current;
    if (!el) return;
    const stopIt = (e: Event) => e.stopPropagation();
    const events = ['wheel', 'touchstart', 'touchmove'] as const;
    events.forEach((n) => el.addEventListener(n, stopIt, { passive: true }));
    return () => events.forEach((n) => el.removeEventListener(n, stopIt));
  }, []);

  const onKeyDown = (e: KeyboardEvent) => {
    if (READ_ALOUD_KEYS.includes(e.key)) e.stopPropagation();
    if (e.key === 'Escape' && !e.defaultPrevented && !isOverlayOpen()) {
      e.preventDefault(); // or the original text would close too
      onClose();
    }
  };

  const topics: { topic: string; facts: { fact: DistilledFact; index: number }[] }[] = [];
  made?.items.forEach((fact, index) => {
    if (topics.length === 0 || topics[topics.length - 1].topic !== fact.topic) topics.push({ topic: fact.topic, facts: [] });
    topics[topics.length - 1].facts.push({ fact, index });
  });

  return (
    <section ref={paneRef} tabIndex={-1} aria-label="Distilled version" className="distilled-pane" data-instead={isInstead || undefined} onKeyDown={onKeyDown}>
      <div className="compare-head">
        {isInstead && <Button size="sm" variant="quiet" icon={ArrowLeft} onClick={onClose}>Lens Reading</Button>}
        <h2 className="compare-title">
          <Distilled className="w-5 h-5" aria-hidden="true" />
          <span>Distilled</span>
          <span className="compare-title-note">· by DunneLens</span>
        </h2>
        {!isInstead && <IconButton icon={X} size="sm" label="Close the distilled version" onClick={onClose} />}
        {made && (
          <p className="compare-note">
            {made.words.toLocaleString()} words, from {made.lens_words.toLocaleString()} in the Lens Reading. Choose a fact to see where it comes from.
          </p>
        )}
        {made && chapter?.state === 'stale' && !chapter.running && (
          <p className="compare-note flex flex-wrap items-center gap-x-2" role="status">
            <span className="text-ink">The Lens Reading has changed since this was made.</span>
            {!readerOnly && <Button size="sm" icon={RotateCw} onClick={make} disabled={isSending}>Distill again</Button>}
          </p>
        )}
      </div>

      <div ref={scrollRef} className="compare-scroll" tabIndex={0} role="group" aria-label="Facts">
        {chapter?.running && (
          <div className="distilled-say">
            <p role="status" className="m-0 inline-flex items-center gap-2">
              <span className="ui-spinner" aria-hidden="true" />
              {hold ?? 'Distilling this chapter…'}
            </p>
            <Button size="sm" onClick={stop} disabled={isSending}>Stop</Button>
          </div>
        )}
        {problem && (
          <div className="distilled-say">
            <p role="alert" className="m-0 text-err">This chapter could not be distilled: {problem}</p>
            {made && chapter?.state !== 'stale' && <Button size="sm" onClick={make} disabled={isSending}>Try again</Button>}
          </div>
        )}
        {made ? (
          <>
            {topics.map(({ topic, facts }) => (
              <section key={facts[0].index}>
                {topic && <h3 className="distilled-topic">{renderInlineText(topic)}</h3>}
                <ul className="distilled-facts">
                  {facts.map(({ fact, index }) => (
                    <li key={index}>
                      {/* Not a <button>: its words could not be selected and copied. */}
                      <span
                        role="button"
                        tabIndex={0}
                        data-fact={index}
                        aria-current={chosen === index ? 'true' : undefined}
                        className="distilled-fact"
                        onClick={() => {
                          if (window.getSelection()?.isCollapsed !== false) onChoose(fact, index);
                        }}
                        onKeyDown={(e) => {
                          if (e.key !== 'Enter' && e.key !== ' ') return;
                          e.preventDefault();
                          onChoose(fact, index);
                        }}
                      >
                        {renderInlineText(fact.text)}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
            {!readerOnly && chapter?.state === 'ready' && !chapter.running && (
              <Button size="sm" variant="quiet" icon={RotateCw} className="mt-4" title="Makes a new one in place of this one" onClick={make} disabled={isSending}>
                Distill again
              </Button>
            )}
          </>
        ) : isError ? (
          <div className="distilled-say">
            <p role="alert" className="m-0 text-err">The distilled version could not be loaded.</p>
            <Button size="sm" onClick={retry}>Try again</Button>
          </div>
        ) : !chapter ? (
          <p role="status" className="text-ui-sm text-ink-muted">Loading…</p>
        ) : chapter.running ? null : chapter.state === 'short' ? (
          <p className="text-ui-sm text-ink-muted">This chapter is too short to distill: the Lens Reading is all there is to say.</p>
        ) : chapter.state === 'unwritten' ? (
          <p className="text-ui-sm text-ink-muted">This chapter has no Lens Reading yet, so there is nothing to distill.</p>
        ) : readerOnly ? (
          <p className="text-ui-sm text-ink-muted">This chapter was sent without a distilled version. Make it on your computer (<strong>Distill the book</strong>, on the book’s page), then send the book again.</p>
        ) : (
          <div className="distilled-say">
            <p className="m-0">
              The language model can write the main points of this chapter as short facts, at most half as long as the Lens Reading. The Lens Reading does not change.
            </p>
            <Button variant="main" size="sm" icon={Distilled} onClick={make} disabled={isSending}>Distill this chapter</Button>
            <p className="m-0 text-caption text-ink-muted">For every chapter at once: <strong>Distill the book</strong>, on the book’s page.</p>
          </div>
        )}
      </div>
    </section>
  );
}
