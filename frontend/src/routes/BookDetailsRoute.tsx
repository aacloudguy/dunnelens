import { useState, useEffect, useMemo, type ReactNode } from 'react';
import { apiFetch } from '../api/client';
import { isReaderOnly } from '../lib/shell';
import { useSendToDevice } from '../hooks/useSendToDevice';
import { useExportToDunneNote } from '../hooks/useExportToDunneNote';
import { useCompressionStatus } from '../hooks/useEditorial';
import { useParams, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  BookOpen,
  AlertCircle,
  RotateCw,
  X,
  Trash2,
  Type,
  Paperclip,
  Check,
  Search,
  Download,
  FileText,
  LensReading,
  MoreHorizontal,
  SourceText,
  Provenance,
  Research,
  NoProvenance,
  Folder as FolderIcon,
  Share,
  Upload,
} from '@/components/ui/icons';
import { apiClient } from '../api/client';
import { useBook, useBookSynopsis, useSemanticStatus } from '../hooks/useBook';
import { useChapters } from '../hooks/useChapters';
import { useSmartChapters, useResumeTarget, useResynthesizeSmartChapter, isHasEditsError } from '../hooks/useSmartChapters';
import { Modal } from '../components/shared/Modal';
import { useLifecycle } from '../hooks/useLifecycle';
import { useModal } from '../store/useModalStore';
import { useSoundEffects, playUiSound } from '../hooks/useSoundEffects';
import { toast } from '../store/useToastStore';
import { getCoverTheme } from '../components/library/BookCard';
import { compressionRatio, lengthFraction } from '../components/library/BookList';
import { useThemeStore } from '../store/useThemeStore';
import { ExpandableTagPanel } from '../components/library/ExpandableTagPanel';
import { formatAuthorList, type SourceLicense } from '../types/domain';
import { renderInlineText } from '../components/reader/CanonicalBlock';
import { plainTitle } from '../lib/titleText';
import { SmartChapterList } from '../components/reader/SmartChapterList';
import { formatRelativeTime } from '../lib/relativeTime';
import { ChapterSynthesisButton } from '../components/book/ChapterSynthesisButton';
import { AttachSourceModal } from '../components/modals/AttachSourceModal';
import { DossierSourcesNotice } from '../components/book/DossierSourcesNotice';
import { GlossaryCard } from '../components/book/GlossaryCard';
import { useGlossary } from '../hooks/useGlossary';
import { NamesCard } from '../components/book/NamesCard';
import { useNameCollection, useNames } from '../hooks/useNames';
import { DistilledCard } from '../components/book/DistilledCard';
import { useDistilledBook } from '../hooks/useDistilled';
import { ReferencesCard } from '../components/book/ReferencesCard';
import { useReferences } from '../hooks/useReferences';
import { SourceLicenses } from '../components/book/SourceLicenses';
import { RenameBookModal } from '../components/library/RenameBookModal';
import { MoveToFolderModal } from '../components/library/MoveToFolderModal';
import { ExportLensDialog } from '../components/library/ExportLensDialog';
import { useBatchExport } from '../hooks/useBatchExport';
import { ErrorBoundary } from '../components/shared/ErrorBoundary';
import { EmptyState } from '../components/shared/EmptyState';
import { Badge, Button, Card, IconButton, Input, Menu } from '../components/ui';

function formatAiProvider(raw?: string): string | null {
  if (!raw) return null;
  const lower = raw.trim().toLowerCase();
  if (lower === 'openrouter') return 'OpenRouter';
  if (lower === 'ollama') return 'Ollama (local)';
  if (lower === 'gemini') return 'Gemini';
  return null;
}

/** "40 min", "1 h 40 min", "2 h". */
function formatMinutes(minutes: number): string {
  const m = Math.max(1, Math.round(minutes));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest > 0 ? `${h} h ${rest} min` : `${h} h`;
}

/** What kind of book it is, in the Library's words; null when the import did not say. */
function kindWord(book: { contentType?: string; sourceFormat?: string; sourceSite?: string | null }): string | null {
  if (book.sourceFormat === 'web' || book.sourceSite) return 'Web article';
  switch (book.contentType) {
    case 'novel': return 'Novel';
    case 'document': return 'Document';
    case 'textbook': return 'Textbook';
    case 'research': return 'Research dossier';
    default: return null;
  }
}

function BookDetailsSkeleton() {
  return (
    <div className="space-y-8" aria-busy="true">
      <p role="status" className="text-caption text-ink-muted m-0">Loading the book…</p>
      <div className="space-y-8 animate-pulse motion-reduce:animate-none" aria-hidden="true">
        <div className="flex flex-col sm:flex-row gap-6 items-start">
          <div className="w-[8.75rem] h-[11.75rem] bg-subtle rounded-md shrink-0" />
          <div className="flex-1 space-y-3 w-full">
            <div className="h-8 bg-subtle rounded w-3/4" />
            <div className="h-4 bg-subtle rounded w-1/3" />
            <div className="h-3 bg-subtle rounded w-1/2" />
            <div className="flex gap-3 pt-4">
              <div className="h-9 bg-subtle rounded w-28" />
              <div className="h-9 bg-subtle rounded w-36" />
            </div>
          </div>
        </div>
        <div className="rounded-xl border border-line p-5 space-y-2">
          <div className="h-3 bg-subtle rounded w-28" />
          <div className="h-4 bg-subtle rounded w-full" />
          <div className="h-4 bg-subtle rounded w-5/6" />
        </div>
        <div className="space-y-2">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="h-11 bg-subtle rounded w-full" />
          ))}
        </div>
      </div>
    </div>
  );
}

function getSynopsisBadgeText(reason?: string): string {
  if (reason === 'insufficient_inputs') return 'Partial inputs';
  if (reason === 'deferred_fast_path') return 'Deferred';
  return 'No model';
}

function getSynopsisCaptionText(reason?: string): string {
  if (reason === 'insufficient_inputs') {
    return 'Structured synopsis: there was not enough source material for a full synopsis.';
  }
  if (reason === 'deferred_fast_path') {
    return 'Structured synopsis: the model synopsis was deferred, so this one was extracted from the source.';
  }
  return 'Structured synopsis: no model was available, so this one was extracted from the source.';
}

function BookDetailsContent() {
  // The iPad/iPhone reader only reads: no compressing, rewriting or exporting there.
  const readerOnly = isReaderOnly();
  const activeTheme = useThemeStore((st) => st.theme);
  const { bookId = '' } = useParams<{ bookId: string }>();
  const navigate = useNavigate();
  const { open } = useModal();

  const {
    book,
    isLoading: isBookLoading,
    isError: isBookError,
    error: bookError,
    refetch: refetchBook,
  } = useBook(bookId);

  const {
    chapters,
    refetch: refetchChapters,
  } = useChapters(bookId);

  const {
    chapters: smartChapters,
    total: smartTotal,
    generated: smartGenerated,
    isLoading: isSmartChaptersLoading,
    refetch: refetchSmartChapters,
  } = useSmartChapters(bookId);

  const {
    synopsis,
    refetch: refetchSynopsis,
  } = useBookSynopsis(bookId);

  const {
    status: semanticStatus,
    isLoading: isSemanticLoading,
    refetch: refetchSemantic,
  } = useSemanticStatus(bookId);
  const glossary = useGlossary(bookId);
  const names = useNames(bookId);
  const references = useReferences(bookId);
  const nameCollection = useNameCollection(bookId, !readerOnly);
  const distilledBook = useDistilledBook(bookId, !readerOnly);
  const distilledStatus = distilledBook.status;

  const { resumeTarget, refetch: refetchResumeTarget } = useResumeTarget(bookId);
  const { data: lifecycleData } = useLifecycle(bookId);

  const queryClient = useQueryClient();
  const { mutateAsync: resynthesizeChapter } = useResynthesizeSmartChapter(bookId);
  const [resynthesizingId, setResynthesizingId] = useState<string | null>(null);
  const [resynthesizeToast, setResynthesizeToast] = useState<string | null>(null);
  const [isRegeneratingSynopsis, setIsRegeneratingSynopsis] = useState(false);
  const [synopsisToast, setSynopsisToast] = useState<string | null>(null);
  const [isAttachModalOpen, setIsAttachModalOpen] = useState(false);
  const [isRenameOpen, setIsRenameOpen] = useState(false);
  const [isFolderModalOpen, setIsFolderModalOpen] = useState(false);
  const [isLensExportOpen, setIsLensExportOpen] = useState(false);
  const lensExport = useBatchExport();
  const sendToDevice = useSendToDevice(bookId);
  const dunneNote = useExportToDunneNote(bookId);
  const { data: compression } = useCompressionStatus(bookId);
  const compressionBusy =
    compression?.run?.status === 'running' || Boolean(compression?.batch) || compression?.status === 'generating';
  const [attachToast, setAttachToast] = useState<string | null>(null);
  const { playClick } = useSoundEffects();
  const [chapterSearchQuery, setChapterSearchQuery] = useState('');
  const [isResynthesizingAll, setIsResynthesizingAll] = useState(false);

  useEffect(() => {
    if (attachToast) {
      const timer = setTimeout(() => setAttachToast(null), 4000);
      return () => clearTimeout(timer);
    }
  }, [attachToast]);

  useEffect(() => {
    if (synopsisToast) {
      const timer = setTimeout(() => setSynopsisToast(null), 4000);
      return () => clearTimeout(timer);
    }
  }, [synopsisToast]);

  useEffect(() => {
    const handleBooksChanged = () => {
      refetchBook();
      refetchChapters();
      refetchSmartChapters();
      refetchSynopsis();
      refetchSemantic();
      refetchResumeTarget();
    };
    window.addEventListener('dunnelens:books-changed', handleBooksChanged);
    return () => {
      window.removeEventListener('dunnelens:books-changed', handleBooksChanged);
    };
  }, [refetchBook, refetchChapters, refetchSmartChapters, refetchSynopsis, refetchSemantic, refetchResumeTarget]);

  const handleRegenerateSynopsis = async () => {
    if (!bookId || isRegeneratingSynopsis) return;
    setIsRegeneratingSynopsis(true);
    setSynopsisToast(null);
    try {
      await apiClient(`/api/books/${bookId}/synopsis/regenerate`, {
        method: 'POST',
      });
      await queryClient.invalidateQueries({ queryKey: ['book-synopsis', bookId] });
      await queryClient.invalidateQueries({ queryKey: ['book', bookId] });
      setSynopsisToast('Synopsis regenerated successfully.');
    } catch (err: any) {
      setSynopsisToast(err?.message || 'Failed to regenerate synopsis.');
    } finally {
      setIsRegeneratingSynopsis(false);
    }
  };

  // Compressing again replaces the reader's edits (chunk 4a); the server refuses until they confirm.
  const [replaceEdits, setReplaceEdits] = useState<{ chapterId?: string; message: string } | null>(null);

  const handleResynthesize = async (smartChapterId: string, confirmReplaceEdits = false) => {
    playUiSound('ui.button.primary');
    setResynthesizingId(smartChapterId);
    setResynthesizeToast(null);
    try {
      await resynthesizeChapter({ smartChapterId, confirmReplaceEdits });
    } catch (err: any) {
      if (isHasEditsError(err)) {
        setReplaceEdits({ chapterId: smartChapterId, message: err.message });
        return;
      }
      const chapter = smartChapters.find((c) => c.id === smartChapterId);
      const failureReason =
        err?.message ||
        chapter?.metadata?.error ||
        chapter?.metadata?.fallback_reason ||
        'Compression failed';
      setResynthesizeToast(
        `Chapter ${chapter?.sequence ?? ''} compression failed: ${failureReason}`
      );
    } finally {
      setResynthesizingId(null);
    }
  };

  const hasFailedOrFallback = smartChapters.some(
    (c) =>
      c.status === 'failed' ||
      c.synthesisType === 'fallback' ||
      Boolean((c.metadata as any)?.fallback_reason) ||
      Boolean((c.metadata as any)?.fell_back)
  );

  const handleResynthesizeAll = async (confirmReplaceEdits = false) => {
    if (!bookId || isResynthesizingAll) return;
    playClick();
    setIsResynthesizingAll(true);
    try {
      await apiClient<{ success: boolean; taskId?: string }>(`/api/books/${bookId}/resynthesize`, {
        method: 'POST',
        body: JSON.stringify({ confirmReplaceEdits }),
      });
      await queryClient.invalidateQueries({ queryKey: ['smart-chapters', 'book', bookId] });
      await queryClient.invalidateQueries({ queryKey: ['book', bookId] });
      await queryClient.invalidateQueries({ queryKey: ['import-queue'] });
      toast.success('The failed chapters will be compressed again. Progress is on the Import page.');
    } catch (err: any) {
      if (isHasEditsError(err)) {
        setReplaceEdits({ message: err.message });
        return;
      }
      toast.error(err?.message || 'Could not compress the chapters again.');
    } finally {
      setIsResynthesizingAll(false);
    }
  };

  // Source check: chapters without attribution rows are shown muted in the Reader.
  const sourceCheck = book?.sourceCheck;
  const [isStartingSourceCheck, setIsStartingSourceCheck] = useState(false);
  // 'started' after the POST; 'running' once the book reports the check running; the toast
  // comes when it stops. (Going straight from 'started' would read the cached, pre-check state.)
  const [sourceCheckWatch, setSourceCheckWatch] = useState<'idle' | 'started' | 'running'>('idle');
  useEffect(() => {
    if (sourceCheckWatch === 'idle' || !sourceCheck) return;
    if (sourceCheck.running) {
      if (sourceCheckWatch === 'started') setSourceCheckWatch('running');
      return;
    }
    if (sourceCheckWatch !== 'running') return;
    setSourceCheckWatch('idle');
    void queryClient.invalidateQueries({ queryKey: ['provenance'] });
    const msg = `Sources checked for ${sourceCheck.verified} of ${sourceCheck.chapters} chapters`;
    if (sourceCheck.verified === sourceCheck.chapters) toast.success(msg);
    else toast.error(`${msg}. The check stopped early, often because the models were still loading. Try again in a few minutes.`);
  }, [sourceCheckWatch, sourceCheck, queryClient]);
  const handleCheckSources = async () => {
    playClick();
    setIsStartingSourceCheck(true);
    try {
      await apiClient(`/api/books/${bookId}/provenance/verify`, { method: 'POST' });
      setSourceCheckWatch('started');
      await queryClient.invalidateQueries({ queryKey: ['book', bookId] });
    } catch (err: any) {
      toast.error(err?.message || 'Could not start the source check');
    } finally {
      setIsStartingSourceCheck(false);
    }
  };

  // "Compress now" on the folded row of waiting chapters: the same background run as the
  // compress button's "All remaining" (ChapterSynthesisButton follows it from the progress poll).
  const [isStartingAll, setIsStartingAll] = useState(false);
  const handleCompressWaiting = async () => {
    if (compressionBusy || isStartingAll) return;
    playClick();
    setIsStartingAll(true);
    try {
      await apiClient(`/api/books/${bookId}/editorial/synthesize-all`, { method: 'POST', body: '{}' });
      toast.success('Compressing the waiting chapters. This goes on in the background; you can leave this page.');
    } catch (err: any) {
      toast.error(err?.message || 'Could not start compressing');
    } finally {
      setIsStartingAll(false);
      await queryClient.invalidateQueries({ queryKey: ['editorial-progress', bookId] });
      await queryClient.invalidateQueries({ queryKey: ['compression-runs'] });
    }
  };

  // Reader-only builds: the book came as a bundle and can be removed from this device.
  const removeFromDevice = async () => {
    const res = await apiFetch(`/api/bundles/${encodeURIComponent(bookId)}`, { method: 'DELETE' });
    if (res.ok) {
      window.dispatchEvent(new Event('dunnelens:books-changed'));
      navigate('/');
    } else {
      toast.error('Could not remove the book from this device.');
    }
  };

  const filteredSmartChapters = useMemo(() => {
    if (!chapterSearchQuery.trim()) return smartChapters;
    const q = chapterSearchQuery.trim().toLowerCase();
    return smartChapters.filter((c) => {
      const titleMatch = plainTitle(c.title).toLowerCase().includes(q);
      const numMatch = `chapter ${c.sequence}`.includes(q) || String(c.sequence) === q;
      return titleMatch || numMatch;
    });
  }, [smartChapters, chapterSearchQuery]);

  const providerLabel = formatAiProvider(book?.aiProvider);
  const isPartialSynopsis = Boolean(
    book?.metadata?.llm_flagged_partial ||
    (book as any)?.metadata_json?.llm_flagged_partial ||
    synopsis?.llmFlaggedPartial
  );

  // Loading state
  if (isBookLoading) {
    return <BookDetailsSkeleton />;
  }

  const is404 =
    !book ||
    (bookError as any)?.status === 404 ||
    bookError?.message?.includes('404') ||
    bookError?.message?.toLowerCase().includes('not found');

  // 404 / Not Found state
  if (is404 || !book) {
    return (
      <EmptyState
        icon={BookOpen}
        title="Book not found"
        body="This book is not in the library any more: it may have been deleted. Go back to the Library to pick another book."
        action={{
          label: 'Back to Library',
          icon: ArrowLeft,
          onClick: () => navigate('/'),
        }}
      />
    );
  }

  // Error state: full region replacement for non-404 errors
  if (isBookError) {
    return (
      <div role="alert" className="rounded-lg border border-err/30 bg-err/10 p-6 text-center max-w-lg mx-auto my-12">
        <AlertCircle className="w-8 h-8 text-err mx-auto mb-2" aria-hidden="true" />
        <h2 className="text-ui font-semibold text-ink mb-1">The book could not be loaded</h2>
        <p className="text-caption text-ink-muted mb-4">
          {bookError?.message || 'The library service did not answer. Check that DunneLens is running, then try again.'}
        </p>
        <Button
          size="sm"
          icon={RotateCw}
          onClick={() => {
            refetchBook();
            refetchChapters();
            refetchSmartChapters();
            refetchSynopsis();
            refetchSemantic();
          }}
        >
          Try again
        </Button>
      </div>
    );
  }

  // Cover spine theme
  const theme = getCoverTheme(book.title + book.id, activeTheme);
  const rawBook = book as any;
  const rawWords = rawBook.chapter_word_count || rawBook.chapterWordCount || book.wordCount || rawBook.total_words;
  const wordCount = rawWords && rawWords > 0 ? rawWords : chapters.reduce((acc, c) => acc + (c.wordCount || 0), 0);
  const chapterCount = book.chapterCount > 0 ? book.chapterCount : chapters.length;

  const importedTime =
    book.importStartedAt ||
    rawBook.import_started_at ||
    book.importCompletedAt ||
    rawBook.import_completed_at ||
    book.createdAt ||
    rawBook.created_at;

  const readyTime =
    book.synthesisCompletedAt ||
    rawBook.synthesis_completed_at ||
    book.attributionCompletedAt ||
    rawBook.attribution_completed_at;

  const formattedImported = importedTime ? formatRelativeTime(importedTime) : '';
  const formattedReady = readyTime ? formatRelativeTime(readyTime) : '';

  const lensWordCount = book.lensWordCount ?? rawBook.lens_word_count ?? 0;
  const lensMinutes = book.lensReadingTimeMinutes ?? rawBook.lens_reading_time_minutes ?? Math.round(lensWordCount / 200);
  const lensTime = lensWordCount > 0 ? formatMinutes(lensMinutes) : null;

  // Navigate to first generated Smart chapter or resume target
  const firstGeneratedSmartChapter = smartChapters.find((sc) => sc.status === 'generated');
  const firstSmartChapterId = firstGeneratedSmartChapter?.id ?? '';
  const hasSmartChapters = Boolean(firstSmartChapterId);

  const resumeSmartChapterId = resumeTarget?.smartChapterId;
  const targetChapterId = resumeSmartChapterId || firstSmartChapterId;
  const isResuming = Boolean(resumeSmartChapterId && resumeTarget?.sequence);
  const readButtonLabel = isResuming ? `Continue: chapter ${resumeTarget?.sequence}` : 'Start reading';
  const fraction = lengthFraction(book.lensLength);
  const ratio = compressionRatio(book.lensLength);

  const readCount = smartChapters.filter((sc) => Boolean(sc.readAt)).length;
  const totalChapters = smartTotal > 0 ? smartTotal : chapterCount;
  const hasUncompressed = smartTotal > 0 ? smartGenerated < smartTotal : chapterCount > 0;

  // Compute pill (F52)
  const computePill = (() => {
    const usage = lifecycleData?.usage_summary;
    if (!usage || !usage.total_tokens || usage.total_tokens <= 0) return null;

    const providers = usage.providers?.length ? usage.providers : [book.aiProvider || ''];
    const providerName = providers.map((p) => formatAiProvider(p) || p).filter(Boolean).join(' and ') || 'a language model';
    const allLocal = providers.every((p) => p === 'ollama');
    const totalTokensFormatted = usage.total_tokens.toLocaleString();

    if (usage.total_cost_usd > 0) {
      const cost = usage.total_cost_usd < 0.01 ? 'under $0.01' : `$${usage.total_cost_usd.toFixed(2)}`;
      return `${cost} (${totalTokensFormatted} tokens via ${providerName})`;
    }

    // A local model costs nothing; OpenRouter reports each call's price (usage.cost).
    return `${totalTokensFormatted} tokens via ${providerName}${allLocal ? ', no cost' : ''}`;
  })();

  const authorLine = formatAuthorList(book.bibliographic?.authors, book.author);
  const kind = kindWord(book);
  const isIndexed = Boolean(semanticStatus && semanticStatus.chunkCount > 0);
  const isResearch = book.contentType === 'research' || rawBook.content_type === 'research';

  // One line of facts under the title: "18 chapters · Lens Reading · about 1/2 the length · 1 h 40 min".
  const facts = [
    totalChapters > 0 ? `${totalChapters} ${totalChapters === 1 ? 'chapter' : 'chapters'}` : null,
    hasSmartChapters
      ? smartTotal > 0 && smartGenerated < smartTotal
        ? `Lens Reading, ${smartGenerated} of ${smartTotal} ready`
        : 'Lens Reading'
      : wordCount > 0
      ? 'Original text only'
      : 'No text yet',
    hasSmartChapters ? fraction : wordCount > 0 ? `${wordCount.toLocaleString()} words` : null,
    hasSmartChapters ? lensTime : null,
  ].filter(Boolean);

  // About this book: what the source says about itself, then what DunneLens made from it.
  const biblio = book.bibliographic;
  const pubYear = biblio?.publication_year ?? biblio?.publicationYear;
  const aboutRows: Array<[string, ReactNode]> = [];
  if (biblio && Array.isArray(biblio.authors) && biblio.authors.length > 0) {
    aboutRows.push([biblio.authors.length > 1 ? 'Authors' : 'Author', formatAuthorList(biblio.authors)]);
  }
  if (biblio?.publisher) aboutRows.push(['Publisher', biblio.publisher]);
  if (pubYear) aboutRows.push(['Year', pubYear]);
  if (biblio?.isbn) aboutRows.push(['ISBN', <span className="font-mono">{biblio.isbn}</span>]);
  if (biblio?.edition) aboutRows.push(['Edition', biblio.edition]);
  if (biblio?.language) aboutRows.push(['Language', String(biblio.language).toUpperCase()]);
  if (wordCount > 0) aboutRows.push(['Original text', `${wordCount.toLocaleString()} words`]);
  if (book.integrityWarning) aboutRows.push(['Import', book.integrityWarning]);
  if (smartTotal > 0) {
    aboutRows.push([
      'Lens chapters',
      `${smartGenerated} of ${smartTotal} compressed${readCount > 0 ? ` · ${readCount} read` : ''}`,
    ]);
  }
  if (lensTime) {
    aboutRows.push([
      'Lens Reading',
      [lensTime, fraction ? `${fraction} (${ratio})${smartGenerated < smartTotal ? ' of the chapters written so far' : ''}` : null].filter(Boolean).join(' · '),
    ]);
  }
  if (formattedImported) aboutRows.push(['Imported', formattedImported]);
  if (formattedReady) aboutRows.push(['Ready', formattedReady]);
  if (computePill) aboutRows.push(['Compression', computePill]);
  const licenses = Array.isArray(book.metadata?.licenses) ? (book.metadata.licenses as SourceLicense[]) : [];
  const classTags = Array.isArray(book.classification?.tags) ? book.classification.tags : [];
  const hasClassBadges = Boolean(book.classification?.contentType || book.classification?.readingLevel);

  return (
    <div className="space-y-8 pb-16">
      {/* ── TOP BAR ── */}
      <div className="flex items-center justify-between py-2 border-b border-line">
        <Button variant="quiet" size="sm" icon={ArrowLeft} onClick={() => navigate('/')}>
          Library
        </Button>
      </div>

      {/* ── HERO: what the book is, and the one main action (read it) ── */}
      <Card as="section" padding="lg" aria-labelledby="book-hero-title" className="flex flex-col sm:flex-row gap-4 sm:gap-6 items-start max-sm:!p-4">
        {/* Cover (3:4). Covers are always dark in every look, so the text on them uses the cover ink, as in the Library. */}
        <div
          className="on-cover relative w-[6.5rem] h-[8.75rem] sm:w-[8.75rem] sm:h-[11.75rem] rounded-md overflow-hidden flex flex-col justify-between p-3 text-cover-ink select-none shrink-0"
          aria-hidden="true"
        >
          <div className={`absolute inset-0 bg-gradient-to-br ${theme.gradient}`} />
          <div className="absolute start-0 top-0 bottom-0 w-2.5 opacity-90" style={{ backgroundColor: theme.spine }} />
          <div className="absolute start-2.5 top-0 bottom-0 w-px bg-cover-ink/20" />
          <div className="relative z-10 ps-2">
            {hasSmartChapters ? <LensReading className="w-4 h-4 opacity-80" /> : <SourceText className="w-4 h-4 opacity-80" />}
          </div>
          <p className="relative z-10 my-auto ps-2 font-title text-caption sm:text-ui-sm font-medium line-clamp-4 leading-snug break-words hyphens-auto">
            {book.title}
          </p>
          <p className="relative z-10 ps-2 m-0 text-caption opacity-90 truncate">{authorLine}</p>
        </div>

        <div className="flex-1 min-w-0 space-y-3">
          <div className="space-y-1">
            <h1 id="book-hero-title" className="reader-title text-h1 text-ink break-words m-0">
              {book.title}
            </h1>
            <p className="text-ui font-medium text-ink-muted m-0">
              {[authorLine, kind].filter(Boolean).join(' · ')}
            </p>
            {facts.length > 0 ? <p className="text-ui-sm text-ink-muted m-0">{facts.join(' · ')}</p> : null}
          </div>

          {/* Actions: one main action. Reading when there is something to read, otherwise compressing. */}
          <div className="flex flex-wrap items-center gap-3 pt-2">
            {hasSmartChapters && (
              <Button
                variant="main"
                icon={LensReading}
                title={
                  isResuming
                    ? `Continue the Lens Reading from chapter ${resumeTarget?.sequence}`
                    : 'Start the Lens Reading from its first chapter'
                }
                onClick={() => {
                  playUiSound('ui.button.primary');
                  navigate(`/read/${book.id}/${targetChapterId}`);
                }}
              >
                {readButtonLabel}
              </Button>
            )}

            {/* Shown only while chapters are left to compress; it is the main action when nothing is readable. */}
            {!readerOnly && hasUncompressed ? (
              <ChapterSynthesisButton
                bookId={book.id}
                generatedCount={smartGenerated}
                totalCount={totalChapters}
                main={!hasSmartChapters}
              />
            ) : null}

            <Button icon={SourceText} title="Open the original text in Research" onClick={() => navigate(`/research/${book.id}`)}>
              Original text
            </Button>

            {!readerOnly && hasSmartChapters ? (
              <Menu
                label="Share and export"
                icon={Share}
                variant="outline"
                align="start"
                items={[
                  {
                    label: sendToDevice.busy ? 'Saving the bundle…' : 'Send to tablet or phone…',
                    icon: Download,
                    hint: 'A .dunnelens file for the DunneLens reader',
                    disabled: sendToDevice.busy,
                    onSelect: () => void sendToDevice.send(),
                  },
                  {
                    label: dunneNote.busy ? 'Exporting to DunneNote…' : 'Export to DunneNote',
                    icon: FileText,
                    hint: 'A notebook linked to the original text',
                    disabled: dunneNote.busy,
                    onSelect: () => void dunneNote.exportNotebook(),
                  },
                  {
                    label: lensExport.progress !== null ? 'Exporting the Lens Reading…' : 'Export Lens Reading…',
                    icon: Upload,
                    hint: 'Markdown, PDF or EPUB',
                    disabled: lensExport.progress !== null,
                    onSelect: () => setIsLensExportOpen(true),
                  },
                ]}
              />
            ) : null}

            {readerOnly ? (
              <Menu
                label="More"
                menuLabel="More for this book"
                icon={MoreHorizontal}
                iconOnly
                variant="outline"
                align="start"
                items={[
                  {
                    label: 'Remove from this device',
                    icon: Trash2,
                    danger: true,
                    hint: 'The book stays in DunneLens on your computer',
                    onSelect: () => void removeFromDevice(),
                  },
                ]}
              />
            ) : (
              <Menu
                label="More"
                menuLabel="More for this book"
                icon={MoreHorizontal}
                iconOnly
                variant="outline"
                align="start"
                items={[
                  { label: 'Rename…', icon: Type, onSelect: () => setIsRenameOpen(true) },
                  {
                    label: book.folderName ? 'Move to another folder…' : 'Move to a folder…',
                    icon: FolderIcon,
                    hint: book.folderName ? `Now in “${book.folderName}”` : undefined,
                    onSelect: () => setIsFolderModalOpen(true),
                  },
                  isResearch && { label: 'Attach a source…', icon: Paperclip, onSelect: () => setIsAttachModalOpen(true) },
                  { kind: 'separator' },
                  {
                    label: isRegeneratingSynopsis
                      ? 'Writing the synopsis…'
                      : synopsis?.content
                      ? 'Write the synopsis again'
                      : 'Write a synopsis',
                    icon: RotateCw,
                    disabled: isRegeneratingSynopsis,
                    onSelect: () => void handleRegenerateSynopsis(),
                  },
                  hasSmartChapters && {
                    label: sourceCheck?.running ? 'Checking sources…' : 'Check sources again',
                    icon: Provenance,
                    disabled: Boolean(sourceCheck?.running) || isStartingSourceCheck,
                    hint: 'Links each sentence to the original text it came from',
                    onSelect: () => void handleCheckSources(),
                  },
                  hasFailedOrFallback && {
                    label: isResynthesizingAll ? 'Starting…' : 'Compress failed chapters again',
                    icon: RotateCw,
                    disabled: isResynthesizingAll,
                    onSelect: () => void handleResynthesizeAll(),
                  },
                  { kind: 'separator' },
                  {
                    label: 'Delete…',
                    icon: Trash2,
                    danger: true,
                    onSelect: () =>
                      open('deleteBook', {
                        bookId: book.id,
                        bookTitle: book.title,
                        chapterCount: chapters.length,
                      }),
                  },
                ]}
              />
            )}
          </div>
          {!hasSmartChapters && !isSmartChaptersLoading && (
            <p className="m-0 text-caption text-ink-muted">
              There is nothing to read yet: no Lens chapter has been compressed. Compress the first chapters to start reading.
            </p>
          )}
        </div>
      </Card>

      {/* ── SYNOPSIS (derived) ── */}
      <Card as="section" padding="lg" aria-labelledby="synopsis-heading">
        <div className="flex flex-wrap items-start justify-between gap-3 mb-3">
          <div className="min-w-0">
            <h2 id="synopsis-heading" className="inline-flex items-center gap-2 text-h3 font-head font-bold text-ink m-0">
              <LensReading className="w-5 h-5 text-accent-ink" aria-hidden="true" />
              Synopsis
            </h2>
            <p className="m-0 mt-0.5 text-caption text-ink-muted">
              Derived text, written from the original
              {synopsis?.fellBack === true ? ` · ${getSynopsisBadgeText(synopsis.fallbackReason)}` : ''}
            </p>
          </div>
          {/* Writing it again is in the book's ··· menu; with no synopsis yet, the offer sits here. */}
          {readerOnly || (synopsis && synopsis.content) ? null : (
            <Button size="sm" icon={RotateCw} loading={isRegeneratingSynopsis} className="shrink-0" onClick={handleRegenerateSynopsis}>
              {isRegeneratingSynopsis ? 'Writing the synopsis…' : 'Write a synopsis'}
            </Button>
          )}
        </div>
        {synopsis && synopsis.content ? (
          <div className="space-y-3">
            {synopsis.fellBack === true && (
              <p className="text-caption text-ink-muted m-0">{getSynopsisCaptionText(synopsis.fallbackReason)}</p>
            )}
            <div className="space-y-3 max-w-[66ch] font-reading">
              {(synopsis.canonicalBlocks && synopsis.canonicalBlocks.length > 0
                ? synopsis.canonicalBlocks
                    .map((b) => (b.type === 'paragraph' ? b.text : ('text' in b ? String(b.text) : '')))
                    .filter((t): t is string => Boolean(t && t.trim()))
                : synopsis.content
                    .split(/\r?\n\s*\r?\n/)
                    .map((p) => p.trim())
                    .filter(Boolean)
              )
                .map((para) => para.replace(/\[PARTIAL:[^\]]*\]/gi, '').trim())
                .filter(Boolean)
                .map((para, idx) => (
                  <p key={idx} className="text-body text-ink leading-relaxed m-0">
                    {renderInlineText(para)}
                  </p>
                ))}
            </div>
            {isPartialSynopsis && (
              <p className="text-caption text-ink-muted m-0">
                Partial synopsis: the source material it could use was limited.
              </p>
            )}
          </div>
        ) : (
          <p className="m-0 text-caption text-ink-muted">
            No synopsis yet. A short overview of the whole book can be written from the original text.
          </p>
        )}
        <SourceLicenses bookId={book.id} licenses={licenses} />
      </Card>

      {/* ── ABOUT THIS BOOK: the source's own details, then what DunneLens made from it ── */}
      {aboutRows.length > 0 || hasClassBadges || classTags.length > 0 ? (
        <Card as="section" padding="lg" aria-labelledby="about-heading">
          <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3">
            <h2 id="about-heading" className="inline-flex items-center gap-2 text-h3 font-head font-bold text-ink m-0">
              <SourceText className="w-5 h-5 text-ink-muted" aria-hidden="true" />
              About this book
            </h2>
            {biblio?.fell_back && (
              <span className="text-caption text-ink-muted">Details guessed from the text, not from catalogue data</span>
            )}
          </div>
          {hasClassBadges ? (
            <div className="flex flex-wrap items-center gap-2 mb-3">
              {book.classification?.contentType && <Badge tone="neutral" icon={null}>{book.classification.contentType}</Badge>}
              {book.classification?.readingLevel && <Badge tone="neutral" icon={null}>Level: {book.classification.readingLevel}</Badge>}
            </div>
          ) : null}
          {classTags.length > 0 ? (
            <div className="mb-3">
              <ExpandableTagPanel tags={classTags} interactive={false} />
            </div>
          ) : null}
          {aboutRows.length > 0 ? (
            <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1.5 m-0 text-ui-sm">
              {aboutRows.map(([label, value]) => (
                <div key={label} className="contents">
                  <dt className="text-ink-muted">{label}</dt>
                  <dd className="m-0 text-ink min-w-0 break-words">{value}</dd>
                </div>
              ))}
            </dl>
          ) : null}
        </Card>
      ) : null}

      {/* ── TWO-COLUMN BODY (chapters / index; stacked on narrow windows) ── */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        <section aria-labelledby="lens-chapters-heading" className="lg:col-span-8 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 border-b border-line pb-2">
            <div>
              <h2 id="lens-chapters-heading" className="inline-flex items-center gap-2 text-h2 font-head font-bold text-ink m-0">
                <LensReading className="w-6 h-6 text-accent-ink" aria-hidden="true" />
                Lens chapters
              </h2>
              <p className="m-0 text-caption text-ink-muted">
                {smartTotal > 0
                  ? `${smartGenerated} of ${smartTotal} compressed${readCount > 0 ? ` · ${readCount} read` : ''}`
                  : 'None planned yet'}
              </p>
            </div>
          </div>

          {/* A dossier's sources added after its Lens Reading was planned (dossierLensService). */}
          {!readerOnly && (
            <DossierSourcesNotice
              bookId={book.id}
              enabled={isResearch || Boolean(lifecycleData?.lifecycle?.re_synthesis_source_id)}
            />
          )}

          {sourceCheck && sourceCheck.chapters > 0 && (sourceCheck.running || sourceCheck.verified < sourceCheck.chapters) && (
            <Card padding="md" className="flex flex-col sm:flex-row sm:items-center gap-3">
              <p role="status" className="m-0 flex-1 inline-flex items-start gap-2 text-ui-sm text-ink">
                {sourceCheck.running ? (
                  <span className="ui-spinner mt-1 shrink-0" aria-hidden="true" />
                ) : (
                  <NoProvenance className="w-5 h-5 mt-0.5 shrink-0 text-ink-muted" aria-hidden="true" />
                )}
                <span>
                  {sourceCheck.running
                    ? `Checking sources: ${sourceCheck.verified} of ${sourceCheck.chapters} chapters done.`
                    : `Sources checked for ${sourceCheck.verified} of ${sourceCheck.chapters} chapters. Unchecked passages are shown muted.`}
                  {!readerOnly && !sourceCheck.running && sourceCheck.retries_at_start ? ' DunneLens tries again the next time it starts.' : ''}
                  {readerOnly && !sourceCheck.running ? ' Check sources on your computer, then send the book again.' : ''}
                </span>
              </p>
              {!readerOnly && !sourceCheck.running && (
                <Button size="sm" icon={RotateCw} loading={isStartingSourceCheck} className="shrink-0" onClick={handleCheckSources}>
                  Check sources again
                </Button>
              )}
            </Card>
          )}

          {smartChapters.length > 0 && (
            <div className="relative">
              <Search className="w-4 h-4 absolute z-10 start-3 top-1/2 -translate-y-1/2 text-ink-muted pointer-events-none" aria-hidden="true" />
              <Input
                type="search"
                size="sm"
                aria-label="Filter chapters by title or number"
                value={chapterSearchQuery}
                onChange={(e) => setChapterSearchQuery(e.target.value)}
                placeholder="Filter chapters…"
                className="!ps-9 !pe-9"
              />
              {chapterSearchQuery && (
                <IconButton icon={X} size="sm" label="Clear filter" className="!absolute end-1 top-1/2 -translate-y-1/2" onClick={() => setChapterSearchQuery('')} />
              )}
            </div>
          )}

          {isSmartChaptersLoading ? (
            <p role="status" className="text-caption text-ink-muted m-0">Loading chapters…</p>
          ) : smartChapters.length > 0 && filteredSmartChapters.length === 0 ? (
            <div className="py-8 text-center rounded-lg border border-line">
              <p className="text-ui-sm font-semibold text-ink m-0">No chapter matches “{chapterSearchQuery}”</p>
              <p className="text-caption text-ink-muted mt-1 mb-0">Filter by part of a chapter title, or by its number.</p>
              <Button variant="quiet" size="sm" className="mt-2" onClick={() => setChapterSearchQuery('')}>
                Clear filter
              </Button>
            </div>
          ) : (
            <SmartChapterList
              smartChapters={filteredSmartChapters}
              resynthesizingId={resynthesizingId}
              onResynthesize={handleResynthesize}
              resynthesizeToast={resynthesizeToast}
              onDismissToast={() => setResynthesizeToast(null)}
              foldQueued={!chapterSearchQuery.trim()}
              queuedAction={
                readerOnly ? undefined : (
                  <Button
                    size="sm"
                    icon={LensReading}
                    loading={isStartingAll}
                    disabled={compressionBusy}
                    title={compressionBusy ? 'Chapters are being compressed now' : 'Compress every waiting chapter in the background'}
                    onClick={() => void handleCompressWaiting()}
                  >
                    {compressionBusy ? 'Compressing…' : 'Compress now'}
                  </Button>
                )
              }
            />
          )}
        </section>

        <aside aria-labelledby="index-heading" className="lg:col-span-4 space-y-6">
          <div className="border-b border-line pb-2">
            <h2 id="index-heading" className="inline-flex items-center gap-2 text-h2 font-head font-bold text-ink m-0">
              <Research className="w-6 h-6 text-ink-muted" aria-hidden="true" />
              Search index
            </h2>
          </div>

          <Card padding="md" className="space-y-2">
            {isSemanticLoading ? (
              <p role="status" className="m-0 inline-flex items-center gap-2 text-caption text-ink-muted">
                <span className="ui-spinner" aria-hidden="true" />
                Checking the search index…
              </p>
            ) : isIndexed ? (
              <>
                <Badge tone="ok">Indexed</Badge>
                <p className="m-0 text-ui-sm text-ink">
                  {semanticStatus!.chunkCount.toLocaleString()} passages of the original text can be searched and traced.
                </p>
              </>
            ) : (
              <>
                <Badge tone="warn">Not indexed</Badge>
                <p className="m-0 text-caption text-ink-muted">
                  The original text has not been split into searchable passages yet. This happens during import; if it stays like this, import the book again.
                </p>
              </>
            )}
            {providerLabel && (
              <p
                className="m-0 text-caption text-ink-muted"
                title="Source text is sent to this provider for compression. Use Ollama for fully local compression."
              >
                Compressed with {providerLabel}
              </p>
            )}
          </Card>

          {distilledStatus && (distilledStatus.running || distilledStatus.left + distilledStatus.ready > 0) && (
            <section aria-labelledby="distilled-heading" className="space-y-4">
              <div className="border-b border-line pb-2">
                <h2 id="distilled-heading" className="text-h2 font-head font-bold text-ink m-0">Distilled version</h2>
              </div>
              <DistilledCard {...distilledBook} />
            </section>
          )}

          {glossary.length > 0 && (
            <section aria-labelledby="glossary-heading" className="space-y-4">
              <div className="border-b border-line pb-2">
                <h2 id="glossary-heading" className="text-h2 font-head font-bold text-ink m-0">Glossary</h2>
              </div>
              <GlossaryCard bookId={book.id} entries={glossary} />
            </section>
          )}

          {(names.length > 0 || Boolean(nameCollection.status && (nameCollection.status.left > 0 || nameCollection.status.running))) && (
            <section aria-labelledby="names-heading" className="space-y-4">
              <div className="border-b border-line pb-2">
                <h2 id="names-heading" className="text-h2 font-head font-bold text-ink m-0">Names</h2>
              </div>
              <NamesCard key={book.id} bookId={book.id} entries={names} collection={nameCollection} />
            </section>
          )}

          {references.length > 0 && (
            <section aria-labelledby="references-heading" className="space-y-4">
              <div className="border-b border-line pb-2">
                <h2 id="references-heading" className="text-h2 font-head font-bold text-ink m-0">References</h2>
              </div>
              <ReferencesCard key={book.id} bookId={book.id} entries={references} />
            </section>
          )}
        </aside>
      </div>

      {synopsisToast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-6 end-6 z-50 flex items-center gap-2 px-4 py-2.5 rounded-lg border border-line bg-surface text-ink text-ui-sm shadow-lg"
        >
          <span>{synopsisToast}</span>
        </div>
      )}

      {attachToast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-6 end-6 z-50 flex items-center gap-2 px-4 py-2.5 rounded-lg border border-line bg-surface text-ink text-ui-sm shadow-lg"
        >
          <Check className="w-4 h-4 text-ok" aria-hidden="true" />
          <span>{attachToast}</span>
        </div>
      )}

      {readerOnly ? null : (
        <ExportLensDialog
          open={isLensExportOpen}
          onClose={() => setIsLensExportOpen(false)}
          count={1}
          // The button shows only when the book has Lens chapters.
          onExport={(opts) => void lensExport.run('lens', [{ ...book, hasSmartContent: true }], opts)}
        />
      )}

      {readerOnly ? null : (
        <RenameBookModal open={isRenameOpen} onClose={() => setIsRenameOpen(false)} bookId={book.id} title={book.title} />
      )}

      {readerOnly ? null : (
        <MoveToFolderModal
          open={isFolderModalOpen}
          onClose={() => setIsFolderModalOpen(false)}
          bookIds={[book.id]}
          currentFolderId={book.folderId ?? null}
        />
      )}

      <Modal
        open={replaceEdits !== null}
        onClose={() => setReplaceEdits(null)}
        title="Replace your edits?"
        description={replaceEdits?.message}
        size="sm"
        footer={
          <>
            <Button variant="quiet" onClick={() => setReplaceEdits(null)}>Keep my edits</Button>
            <Button
              variant="danger"
              onClick={() => {
                const target = replaceEdits;
                setReplaceEdits(null);
                if (target?.chapterId) handleResynthesize(target.chapterId, true);
                else handleResynthesizeAll(true);
              }}
            >
              Replace my edits
            </Button>
          </>
        }
      >
        <p className="text-caption text-ink-muted">
          Your edited text is kept in each chapter&rsquo;s History (Reader, History), where you can restore it.
        </p>
      </Modal>

      {isAttachModalOpen && (
        <AttachSourceModal
          open={isAttachModalOpen}
          onClose={() => setIsAttachModalOpen(false)}
          dossierId={book.id}
          onSuccessToast={(msg) => setAttachToast(msg)}
        />
      )}
    </div>
  );
}

export default function BookDetailsRoute() {
  // Keyed by book: React Router reuses this element when only :bookId changes, and the page's
  // state (dialogs, errors, a source check being watched) belongs to the book it was set for.
  const { bookId = '' } = useParams<{ bookId: string }>();
  return (
    <ErrorBoundary key={bookId}>
      <BookDetailsContent />
    </ErrorBoundary>
  );
}

