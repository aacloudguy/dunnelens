import React, { useEffect, useRef, useCallback } from 'react';
import { useParams, useNavigate, useLocation, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ArrowUp, BookOpen, Plus, X, SourceText, LensReading, Dossier } from '@/components/ui/icons';
import { useQueryClient } from '@tanstack/react-query';
import { useBook } from '../hooks/useBook';
import { isReaderOnly } from '../lib/shell';
import { useOriginalChapters } from '../hooks/useChapters';
import { useLifecycle } from '../hooks/useLifecycle';
import { useDossierPendingSources } from '../hooks/useDossierPendingSources';
import { DossierSourcesNotice } from '../components/book/DossierSourcesNotice';
import { useResynthesizeDossier } from '../hooks/useResynthesis';
import { AttachSourceModal } from '../components/modals/AttachSourceModal';
import { TitleText } from '../components/shared/TitleText';
import { plainTitle } from '../lib/titleText';
import { useLayoutStore } from '../store/useLayoutStore';
import { NoTextNotice, findSourceTarget } from '../components/research/OriginalText';
import { OriginalBook, type OriginalBookHandle, type OriginalPlace } from '../components/research/OriginalBook';
import { useReducedMotion } from '../hooks/useReducedMotion';
import { toast } from '../store/useToastStore';
import { playUiSound } from '../audio/soundPlayer';
import type { Chapter } from '../types/domain';
import { Badge, Button, IconButton, Select } from '../components/ui';
import type { BookLifecycleDetails } from '../types/domain';

// ---------------------------------------------------------------------------
// ResearchViewerRoute — Phase 5.3b.1 / 5.8.0h.1
// Paper-style source viewer. Shows raw canonical blocks (no Smart content).
// Receives ?highlight=chk-A[,chk-B,chk-C], resolves each chunk to its real
// canonical block IDs (blk-...), and highlights every matching block.
//
// History: pre-5.8.0h this used `chunk.sequence` — which is a semantic-chunk
// counter, NOT a canonical-block render index. Chunk sequence 47 pointed at
// `block-47` which either didn't exist or mapped to unrelated content. The
// fix is to resolve via the chunk's canonical_json block IDs.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Chapter nav sidebar item
// ---------------------------------------------------------------------------
interface ChapterNavItemProps {
  chapter: Chapter;
  isActive: boolean;
  onClick: () => void;
}

function ChapterNavItem({ chapter, isActive, onClick }: ChapterNavItemProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={isActive ? 'true' : undefined}
      className={`w-full text-start px-3 py-2 rounded-md text-ui-sm transition-colors ${
        isActive
          ? 'bg-select-wash shadow-[inset_0.1875rem_0_0_rgb(var(--select-bar))] text-ink font-semibold'
          : 'text-ink-muted hover:text-ink hover:bg-subtle'
      }`}
    >
      <span className="line-clamp-2"><TitleText title={chapter.title || `Chapter ${chapter.number ?? ''}`} /></span>
    </button>
  );
}

// ---------------------------------------------------------------------------
// Dossier manifest (F52): the sources appended to a dossier, oldest first.
// ---------------------------------------------------------------------------
function DossierManifest({ appendLog }: { appendLog?: BookLifecycleDetails['append_log'] }) {
  return (
    <section aria-label="Sources in this dossier" className="space-y-2">
      <h2 className="text-caption font-semibold text-ink-muted flex items-center gap-1.5">
        <Dossier className="w-4 h-4" />
        <span>Sources in this dossier</span>
      </h2>
      {appendLog && appendLog.length > 0 ? (
        <ul className="space-y-2">
          {appendLog.map((entry) => {
            const dateStr = entry.appended_at
              ? new Date(entry.appended_at).toLocaleDateString('en-US', {
                  month: 'short',
                  day: 'numeric',
                  year: 'numeric',
                })
              : '';
            const hashShort = entry.file_hash ? entry.file_hash.substring(0, 8) : null;
            const type = (entry.source_type || '').toLowerCase();
            const badgeText = type === 'web' ? 'Web' : type === 'paste' ? 'Pasted' : 'File';
            let label = entry.file_name || entry.source_url || entry.source_id;
            if (type === 'paste' && !label.startsWith('"')) {
              label = `"${label}"`;
            }

            return (
              <li key={entry.id} className="p-2 rounded-md border border-line bg-surface space-y-1">
                <div className="flex items-center gap-1.5 min-w-0">
                  <Badge className="shrink-0">{badgeText}</Badge>
                  <span className="truncate font-medium text-ink text-caption" title={label}>
                    {label}
                  </span>
                </div>
                <p className="text-caption text-ink-muted">
                  {(entry.word_count || 0).toLocaleString()} words{dateStr ? ` · ${dateStr}` : ''}
                </p>
                {hashShort && (
                  <p className="text-caption text-ink-muted font-mono">hash {hashShort}…</p>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-caption text-ink-muted">
          No sources added yet. Use "Add a source" to put a file, web page or pasted text in this dossier.
        </p>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Main route
// ---------------------------------------------------------------------------
export default function ResearchViewerRoute() {
  const readerOnly = isReaderOnly();
  const { bookId } = useParams<{ bookId: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const reducedMotion = useReducedMotion();

  const returnTo = (location.state as { returnTo?: string } | null)?.returnTo ?? (readerOnly ? '/' : '/research');

  // Highlight param: ?highlight=chk-A or ?highlight=chk-A,chk-B,chk-C
  const highlightParam = searchParams.get('highlight');
  // &chapter=<id>: the chapter whose link was chosen. Without it, the first chunk's chapter opens;
  // with no highlight, the chapter to start at.
  const chapterParam = searchParams.get('chapter');

  const { book, isLoading: bookLoading, isError: bookError } = useBook(bookId || '');
  const { chapters, isLoading: chaptersLoading, isError: chaptersError } = useOriginalChapters(bookId || '');

  const isDossier = Boolean(
    book?.contentType === 'research' ||
    (book as any)?.content_type === 'research' ||
    book?.sourceFormat === 'dossier' ||
    book?.sourceSite === 'Multi-Source Dossier' ||
    bookId?.startsWith('book-dossier-')
  );

  const { data: lifecycleData } = useLifecycle(bookId || null);
  const resynthesisMutation = useResynthesizeDossier(bookId);
  const [toastMessage, setToastMessage] = React.useState<string | null>(null);
  const [newBookId, setNewBookId] = React.useState<string | null>(null);
  const queryClient = useQueryClient();
  const [isAttachModalOpen, setIsAttachModalOpen] = React.useState(false);
  const [showScrollTop, setShowScrollTop] = React.useState(false);
  const mainPanelRef = useRef<HTMLElement | null>(null);

  const handleScroll = useCallback(() => {
    const mainTop = mainPanelRef.current?.scrollTop || 0;
    const windowTop = window.scrollY || document.documentElement.scrollTop || 0;
    setShowScrollTop(mainTop > 300 || windowTop > 300);
  }, []);

  useEffect(() => {
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, [handleScroll]);

  const scrollToTop = () => {
    // At once: the way back through a whole book is long.
    if (mainPanelRef.current) mainPanelRef.current.scrollTop = 0;
    window.scrollTo({ top: 0, behavior: 'smooth' });
    document.documentElement.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // A dossier that already has a Lens Reading opens it instead of making another one.
  const { data: dossierPending } = useDossierPendingSources(bookId, isDossier && !readerOnly);
  const lensBookId = dossierPending?.lensBookId && dossierPending.lensBookId !== bookId ? dossierPending.lensBookId : null;

  const canSynthesize = Boolean(
    !lensBookId &&
    (book?.contentType === 'research' || (book as any)?.content_type === 'research') &&
    lifecycleData?.lifecycle &&
    lifecycleData.lifecycle.in_library === 0 &&
    lifecycleData.lifecycle.in_research === 1
  );

  const handleSynthesize = async () => {
    try {
      const res = await resynthesisMutation.mutateAsync();
      toast.success('Making the Lens Reading. Progress is on the Import page.');
      setToastMessage('Making the Lens Reading. Progress is on the Import page.');
      await queryClient.invalidateQueries({ queryKey: ['import-queue'] });
      await queryClient.invalidateQueries({ queryKey: ['books'] });
      await queryClient.invalidateQueries({ queryKey: ['sources'] });
      await queryClient.invalidateQueries({ queryKey: ['dossiers'] });
      if (res?.bookId) {
        setNewBookId(res.bookId);
      }
    } catch (err: any) {
      const msg = err?.message || 'Could not start making the Lens Reading.';
      toast.error(msg);
      setToastMessage(msg);
    }
  };

  // Roadmap 5c: formulas read from a PDF, typeset on request (device-only, remembered).
  const researchTypeset = useLayoutStore((s) => s.researchTypeset);
  const setResearchTypeset = useLayoutStore((s) => s.setResearchTypeset);
  const [hasFormulas, setHasFormulas] = React.useState(false);


  /** The chapter on show: it changes as the text is scrolled. */
  const [activeChapterId, setActiveChapterId] = React.useState<string | null>(null);
  /** Where to go in the text, and what to highlight there. A new object goes there again. */
  const [place, setPlace] = React.useState<OriginalPlace | null>(null);
  const originalBook = useRef<OriginalBookHandle>(null);
  const goToChapter = (chapterId: string) => setPlace({ chapterId, blockIds: [] });
  useEffect(() => {
    if (place) originalBook.current?.goTo(place);
  }, [place]);

  // ?highlight names passages: they are looked up as the blocks they are made of (5.8.0h.1).
  const isListed = chapters.length > 0;
  const askedChapterId = chapters.some((c) => c.id === chapterParam) ? chapterParam : null;
  useEffect(() => {
    if (!isListed) return;
    const chunkIds = (highlightParam ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    if (chunkIds.length === 0) {
      setPlace({ chapterId: askedChapterId, blockIds: [] });
      return;
    }
    let isMounted = true;
    void findSourceTarget(chunkIds, askedChapterId).then((target) => {
      if (isMounted) setPlace(target);
    });
    return () => {
      isMounted = false;
    };
  }, [highlightParam, askedChapterId, isListed, bookId]);

  // The list keeps the chapter on show in view, without moving the page.
  const asideRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const aside = asideRef.current;
    const item = aside?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!aside || !item) return;
    const view = aside.getBoundingClientRect();
    const box = item.getBoundingClientRect();
    if (box.top < view.top || box.bottom > view.bottom) aside.scrollTop += box.top - view.top - (view.height - box.height) / 2;
  }, [activeChapterId]);

  const handleReturn = useCallback(() => {
    navigate(returnTo);
  }, [navigate, returnTo]);

  if (bookLoading) {
    return (
      <p role="status" className="max-w-3xl mx-auto px-4 py-10 text-ink-muted text-ui-sm">
        Loading the original text…
      </p>
    );
  }

  if (bookError || !book) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-10 space-y-4">
        <Button variant="quiet" size="sm" icon={ArrowLeft} onClick={handleReturn}>
          Back
        </Button>
        <div role="alert" className="space-y-1">
          <p className="text-ui font-semibold text-ink">Couldn't open this source</p>
          <p className="text-ui-sm text-ink-muted">
            It may have been deleted, or the library service did not answer. Go back to Research and open it again.
          </p>
        </div>
      </div>
    );
  }

  const totalWords = book.wordCount ?? 0;
  const chapterCount = chapters.length || book.chapterCount || 0;

  return (
    <div className="min-h-screen bg-surface text-ink">
      <div className="sticky top-[var(--shell-toolbar-h,0px)] z-10 bg-surface backdrop-blur-sm border-b border-line">
        <div className="max-w-5xl mx-auto px-4 py-2 flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap min-w-0">
            {returnTo.startsWith('/read') ? (
              <Button variant="quiet" size="sm" icon={LensReading} onClick={handleReturn}>
                Back to the Lens Reading
              </Button>
            ) : (
              <Button variant="quiet" size="sm" icon={ArrowLeft} onClick={handleReturn}>
                Research
              </Button>
            )}
            {/* Product rule: this view is the verbatim source, so it says so in words and glyph. */}
            <p className="inline-flex items-center gap-1.5 text-ui-sm font-semibold text-ink">
              <SourceText className="w-5 h-5 text-ink-muted" />
              <span>Original text</span>
              <span className="font-normal text-ink-muted hidden sm:inline">
                {hasFormulas && researchTypeset
                  ? '· word for word, with formulas typeset by DunneLens (dotted underline)'
                  : '· word for word, never changed'}
              </span>
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {hasFormulas && (
              <Button
                variant="quiet"
                size="sm"
                aria-pressed={researchTypeset}
                title="Formulas DunneLens read from the PDF, typeset over the page's text and marked with a dotted underline. Off: the page's text, word for word."
                onClick={() => setResearchTypeset(!researchTypeset)}
              >
                {researchTypeset ? 'Show the page’s text' : 'Show typeset formulas'}
              </Button>
            )}
            {/* The Book page holds everything about the book, Delete included (its ··· menu). */}
            {!returnTo.startsWith('/read') && (
              <Button
                variant="quiet"
                size="sm"
                icon={BookOpen}
                onClick={() => navigate(`/book/${book.id}`)}
              >
                Book details
              </Button>
            )}

            {/* The iPad/iPhone reader only reads: no adding, deleting or compressing there. */}
            {isDossier && !readerOnly && (
              <Button
                size="sm"
                icon={Plus}
                onClick={() => {
                  playUiSound('ui.button.secondary');
                  setIsAttachModalOpen(true);
                }}
              >
                Add a source
              </Button>
            )}

            {lensBookId && !readerOnly && (
              <Button variant="main" size="sm" icon={LensReading} onClick={() => navigate(`/book/${lensBookId}`)}>
                Open the Lens Reading
              </Button>
            )}

            {canSynthesize && !readerOnly && (
              <Button variant="main" size="sm" icon={LensReading} loading={resynthesisMutation.isPending} onClick={handleSynthesize}>
                {resynthesisMutation.isPending ? 'Starting…' : 'Make the Lens Reading'}
              </Button>
            )}
          </div>
        </div>
        {toastMessage && (
          <div role="status" className="bg-accent-wash border-t border-line px-4 py-1.5 text-caption text-accent-ink font-medium flex items-center justify-between max-w-5xl mx-auto">
            <div className="flex items-center gap-2">
              <span>{toastMessage}</span>
              {newBookId && (
                <Button variant="quiet" size="sm" icon={LensReading} className="ms-2" onClick={() => navigate(`/book/${newBookId}`)}>
                  Go to the Lens Reading
                </Button>
              )}
            </div>
            <IconButton icon={X} size="sm" label="Dismiss message" className="ms-2" onClick={() => setToastMessage(null)} />
          </div>
        )}
      </div>

      {isDossier && !readerOnly && bookId ? (
        <div className="max-w-5xl mx-auto px-2 sm:px-4 pt-4 empty:hidden">
          <DossierSourcesNotice bookId={bookId} />
        </div>
      ) : null}

      <div className="max-w-5xl mx-auto px-2 sm:px-4 py-4">
        <div
          className="flex gap-8 h-[calc(100vh-var(--header-height,10rem))]"
          style={{ '--header-height': '10rem' } as React.CSSProperties}
        >
          <aside ref={asideRef} className="w-56 shrink-0 hidden md:block overflow-y-auto pe-2">
            <div className="space-y-4">
              <div className="space-y-1">
                <h1 className="text-ui font-semibold text-ink leading-snug line-clamp-4">
                  {book.title}
                </h1>
                {book.author && !isDossier && (
                  <p className="text-ui-sm text-ink-muted">{book.author}</p>
                )}
                {book.sourceSite && !isDossier && (
                  <Badge className="font-mono max-w-full truncate">{book.sourceSite}</Badge>
                )}
                <p className="text-caption text-ink-muted pt-1">
                  {chapterCount} {chapterCount === 1 ? 'chapter' : 'chapters'}
                  {totalWords > 0 && ` \u00b7 ${totalWords.toLocaleString()} words`}
                </p>
              </div>

              {chaptersLoading ? (
                <p role="status" className="text-caption text-ink-muted">Loading chapters…</p>
              ) : (
                <nav aria-label="Chapter list" className="space-y-0.5">
                  {chapters.map((ch) => (
                    <ChapterNavItem
                      key={ch.id}
                      chapter={ch}
                      isActive={ch.id === activeChapterId}
                      onClick={() => goToChapter(ch.id)}
                    />
                  ))}
                </nav>
              )}

              {/* Dossier Manifest (F52) */}
              {isDossier && (
                <div className="pt-4 border-t border-line">
                  <DossierManifest appendLog={lifecycleData?.append_log} />
                </div>
              )}
            </div>
          </aside>

          <main
            ref={mainPanelRef}
            onScroll={handleScroll}
            aria-label="Original text"
            className="flex-1 min-w-0 overflow-y-auto [overflow-anchor:none] pe-1 sm:pe-4"
          >
            <div className="md:hidden mb-6 pb-4 border-b border-line space-y-1">
              <h1 className="text-h3 font-semibold text-ink leading-snug">{book.title}</h1>
              {book.author && !isDossier && <p className="text-ui-sm text-ink-muted">{book.author}</p>}
              <p className="text-caption text-ink-muted">
                {chapterCount} {chapterCount === 1 ? 'chapter' : 'chapters'}
                {totalWords > 0 && ` \u00b7 ${totalWords.toLocaleString()} words`}
              </p>
              {!chaptersLoading && chapters.length > 0 && (
                <Select
                  size="sm"
                  className="mt-2"
                  value={activeChapterId ?? ''}
                  onChange={(e) => goToChapter(e.target.value)}
                  aria-label="Chapter"
                >
                  {chapters.map((ch) => (
                    <option key={ch.id} value={ch.id}>
                      {plainTitle(ch.title) || `Chapter ${ch.number ?? ''}`}
                    </option>
                  ))}
                </Select>
              )}

              {/* Mobile Dossier Manifest (F52) */}
              {isDossier && (
                <div className="mt-4 pt-3 border-t border-line">
                  <DossierManifest appendLog={lifecycleData?.append_log} />
                </div>
              )}
            </div>

            <div className="max-w-prose">
              {isListed ? (
                <OriginalBook
                  key={bookId}
                  ref={originalBook}
                  chapters={chapters}
                  bookId={!isReaderOnly() && bookId && !bookId.startsWith('book-dossier-') ? bookId : undefined}
                  highlight={place}
                  scrollerRef={mainPanelRef}
                  reducedMotion={reducedMotion}
                  typesetFormulas={researchTypeset}
                  onHasFormulas={setHasFormulas}
                  onChapter={setActiveChapterId}
                  titleLevel={2}
                />
              ) : chaptersLoading ? (
                <p role="status" className="text-ui-sm text-ink-muted">Loading the original text…</p>
              ) : chaptersError ? (
                <p role="alert" className="text-ui-sm text-err">
                  Couldn't load the original text. Go back to Research and open the source again.
                </p>
              ) : (
                <NoTextNotice />
              )}
            </div>
          </main>
        </div>
      </div>

      {showScrollTop && (
        <IconButton icon={ArrowUp} label="Scroll to top" variant="outline" className="!fixed bottom-6 end-6 z-40" onClick={scrollToTop} />
      )}

      {isAttachModalOpen && (
        <AttachSourceModal
          open={isAttachModalOpen}
          onClose={() => setIsAttachModalOpen(false)}
          dossierId={book.id}
          onSuccessToast={(msg) => {
            toast.success(msg);
            setToastMessage(msg);
          }}
        />
      )}

    </div>
  );
}