import { useState, useEffect, useRef, useCallback } from 'react';
import { safeHttpUrl } from '@/utils/safeUrl';
import {
  Search,
  CheckSquare,
  Square,
  ExternalLink,
  Eye,
  Link2,
  Plus,
  BookmarkPlus,
  ImportTray,
  SourceText,
} from '@/components/ui/icons';
import { Modal } from '../shared/Modal';
import { apiClient } from '../../api/client';
import { useImportQueueStore } from '../../store/useImportQueueStore';
import { toast } from '../../store/useToastStore';
import { useSoundEffects } from '../../hooks/useSoundEffects';
import { Book } from '../../types/domain';
import { Button, Card, Chip, Field, IconButton, Input, Segmented } from '../ui';

interface SearchResult {
  id: string;
  title: string;
  url: string;
  sourceSite: string;
  sourceType: string;
  snippet: string;
  author: string | null;
  publishedDate: string | null;
  isAccessible: boolean;
}

/** A site and its own search page for the words searched. */
interface SearchSite {
  name: string;
  url: string;
}

interface WebSearchResponse {
  success: boolean;
  results: SearchResult[];
  count: number;
  /** Sources that failed or did not reply in time. */
  unanswered?: SearchSite[];
  /** Sites DunneLens does not search itself: the person does, in the browser. */
  elsewhere?: SearchSite[];
}

interface WebPreviewResponse {
  success: boolean;
  preview: {
    url: string;
    finalUrl: string;
    metadata: {
      title?: string;
      siteName?: string;
      author?: string;
      description?: string;
      wordCount?: number;
    };
    chaptersCount: number;
    detectedChapters: { number: number; title: string; wordCount: number }[];
    snippet: string;
    wordCount: number;
  };
}

interface WebImportTabProps {
  onSuccess: (book: Book) => void;
}

const CATEGORIES = [
  { key: 'all', label: 'All sources' },
  { key: 'research', label: 'Research and arXiv' },
  { key: 'books', label: 'Books and classics' },
  { key: 'tech', label: 'Tech and RFCs' },
  { key: 'reference', label: 'Reference and wikis' },
] as const;

/** "Wikipedia", "Wikipedia and arXiv", "Wikipedia, arXiv and Crossref". */
const listNames = (names: string[]) =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

type Category = (typeof CATEGORIES)[number]['key'];

const POPULAR_TOPICS = [
  'Continuous attractors',
  'Distributed consensus',
  'Neural dynamics',
  'Quantum computing',
  'Compiler architecture',
  'Frankenstein',
  'Relativity',
];

/** Opens a site's own search in the browser. */
function SiteSearchLink({ site }: { site: SearchSite }) {
  return (
    <a href={safeHttpUrl(site.url)} target="_blank" rel="noopener noreferrer" className="ui-btn" data-variant="outline" data-size="sm">
      <ExternalLink aria-hidden="true" strokeWidth={2} />
      <span>Search {site.name}</span>
    </a>
  );
}

export function WebImportTab({ onSuccess }: WebImportTabProps) {
  const { enqueueWeb, enqueueWebMulti } = useImportQueueStore();
  const { playClick } = useSoundEffects();

  const [mode, setMode] = useState<'search' | 'url'>('search');

  // Search state
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<Category>('all');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [unanswered, setUnanswered] = useState<SearchSite[]>([]);
  const [elsewhere, setElsewhere] = useState<SearchSite[]>([]);
  const [searchFailed, setSearchFailed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [previewItem, setPreviewItem] = useState<SearchResult | null>(null);
  const [enqueuingId, setEnqueuingId] = useState<string | null>(null);

  // Direct URL state
  const [directUrl, setDirectUrl] = useState('');
  const [inspectingUrl, setInspectingUrl] = useState(false);
  const [urlPreview, setUrlPreview] = useState<WebPreviewResponse['preview'] | null>(null);
  const [urlError, setUrlError] = useState<string | null>(null);
  const [customTitle, setCustomTitle] = useState('');

  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const doSearch = useCallback(async (q: string, cat: Category) => {
    const trimmed = q.trim();
    abortRef.current?.abort();
    if (!trimmed) {
      setResults([]);
      setSearched(false);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setSearched(true);
    setSelected(new Set());
    setUnanswered([]);
    setElsewhere([]);
    setSearchFailed(false);

    try {
      const params = new URLSearchParams({ q: trimmed, limit: '14' });
      if (cat !== 'all') params.set('category', cat);
      const data = await apiClient<WebSearchResponse>(`/api/web/search?${params.toString()}`, { signal: controller.signal });
      if (controller.signal.aborted) return; // a newer search has taken over
      setResults(data.results ?? []);
      setUnanswered(data.unanswered ?? []);
      setElsewhere(data.elsewhere ?? []);
    } catch {
      if (controller.signal.aborted) return;
      setResults([]);
      setSearchFailed(true);
    } finally {
      if (abortRef.current === controller) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      void doSearch(query, category);
    }, 300);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [query, category, doSearch]);

  const handleCategoryChange = (cat: Category) => {
    setCategory(cat);
    void doSearch(query, cat);
  };

  const toggleSelect = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const clearSelection = () => setSelected(new Set());

  // Enqueue single search item
  const handleEnqueueSingle = async (item: SearchResult) => {
    playClick();
    setEnqueuingId(item.id);
    try {
      const task = await enqueueWeb({
        url: item.url,
        title: item.title,
        author: item.author || undefined,
        description: item.snippet,
        contentType: item.sourceType === 'research' ? 'research' : 'web',
      });
      onSuccess({
        id: task.bookId || `pending-${task.id}`,
        title: item.title,
        author: item.author || 'Web Author',
        description: item.snippet,
        contentType: item.sourceType === 'research' ? 'research' : 'web',
        chapterCount: 1,
        readChapterCount: 0,
        wordCount: 0,
        hasSmartContent: false,
        sourceFormat: 'web',
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Could not start importing the page.';
      console.error('Enqueue error:', err);
      toast.error(errMsg);
    } finally {
      setEnqueuingId(null);
    }
  };

  // Enqueue multi selection as a dossier
  const handleEnqueueSelectedBatch = async () => {
    if (selected.size === 0) return;
    playClick();
    const selectedItems = results.filter((r) => selected.has(r.id));
    const sources = selectedItems.map((r) => ({ url: r.url, title: r.title }));

    try {
      const dossierTitle = `${query.trim() || 'Web'} Research Dossier (${sources.length} Sources)`;
      const task = await enqueueWebMulti({
        sources,
        title: dossierTitle,
        description: `Curated multi-source dossier containing ${sources.length} online articles and papers.`,
      });

      onSuccess({
        id: task.bookId || `pending-${task.id}`,
        title: dossierTitle,
        author: 'Multiple Web Contributors',
        description: `Research dossier containing ${sources.length} sources`,
        contentType: 'research',
        chapterCount: sources.length,
        readChapterCount: 0,
        wordCount: 0,
        hasSmartContent: false,
        sourceFormat: 'web',
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Could not start importing the pages.';
      console.error('Batch enqueue error:', err);
      toast.error(errMsg);
    }
  };

  // Direct URL Inspection
  const handleInspectUrl = async () => {
    if (!directUrl.trim()) return;
    playClick();
    setInspectingUrl(true);
    setUrlError(null);
    setUrlPreview(null);

    try {
      const res = await apiClient<WebPreviewResponse>('/api/web/preview', {
        method: 'POST',
        body: JSON.stringify({ url: directUrl.trim() }),
      });
      setUrlPreview(res.preview);
      setCustomTitle(res.preview.metadata?.title || '');
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Failed to inspect web URL.';
      setUrlError(errMsg);
      toast.error(errMsg);
    } finally {
      setInspectingUrl(false);
    }
  };

  const handleEnqueueDirectUrl = async () => {
    if (!directUrl.trim()) return;
    playClick();
    try {
      const titleToUse = customTitle.trim() || urlPreview?.metadata?.title || directUrl.trim();
      const task = await enqueueWeb({
        url: directUrl.trim(),
        title: titleToUse,
        author: urlPreview?.metadata?.author,
        description: urlPreview?.snippet,
      });

      onSuccess({
        id: task.bookId || `pending-${task.id}`,
        title: titleToUse,
        author: urlPreview?.metadata?.author || 'Web Author',
        description: urlPreview?.snippet || '',
        contentType: 'web',
        chapterCount: urlPreview?.chaptersCount || 1,
        readChapterCount: 0,
        wordCount: urlPreview?.wordCount || 0,
        hasSmartContent: false,
        sourceFormat: 'web',
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Could not start importing the page.';
      setUrlError(errMsg);
      toast.error(errMsg);
    }
  };

  return (
    <div className="flex flex-col gap-6 pb-24">
      {/* ── Mode ── */}
      <Segmented
        label="Find a web page by"
        value={mode}
        onChange={setMode}
        options={[
          { value: 'search', label: 'Search', icon: Search },
          { value: 'url', label: 'Web address', icon: Link2 },
        ]}
      />

      {/* ── Search ── */}
      {mode === 'search' && (
        <div className="space-y-4">
          <div className="relative">
            <Search
              className="absolute z-10 start-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-ink-muted pointer-events-none"
              aria-hidden="true"
            />
            <Input
              type="search"
              aria-label="Search the web for sources"
              className="!ps-9"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search arXiv, Open Library, Wikipedia and RFCs…"
            />
          </div>

          {!searched && (
            <div className="space-y-2">
              <p className="text-caption text-ink-muted font-semibold">Suggested topics</p>
              <div className="flex flex-wrap gap-1.5">
                {POPULAR_TOPICS.map((topic) => (
                  <Chip
                    key={topic}
                    onClick={() => {
                      setQuery(topic);
                      void doSearch(topic, category);
                    }}
                  >
                    {topic}
                  </Chip>
                ))}
              </div>
            </div>
          )}

          <div className="flex items-center gap-2 flex-wrap" role="group" aria-label="Filter by source">
            {CATEGORIES.map((cat) => (
              <Chip key={cat.key} pressed={category === cat.key} onClick={() => handleCategoryChange(cat.key)}>
                {cat.label}
              </Chip>
            ))}
          </div>

          {!loading && elsewhere.map((site) => (
            <div key={site.name} className="flex flex-wrap items-center gap-3 rounded-md border border-line bg-surface p-3">
              <p className="flex-1 min-w-[14rem] text-ui-sm text-ink">
                {site.name} is searched in your browser. Download the book there as an EPUB, then import it on the File tab.
              </p>
              <SiteSearchLink site={site} />
            </div>
          ))}

          {!loading && unanswered.length > 0 && (
            <div role="status" className="flex flex-wrap items-center gap-3 rounded-md border border-line bg-surface p-3">
              <p className="flex-1 min-w-[14rem] text-ui-sm text-ink">
                {listNames(unanswered.map((s) => s.name))} did not answer, so {unanswered.length === 1 ? 'its' : 'their'} results are missing. Try again, or search there yourself.
              </p>
              {unanswered.map((site) => <SiteSearchLink key={site.name} site={site} />)}
              <Button size="sm" onClick={() => void doSearch(query, category)}>Try again</Button>
            </div>
          )}

          {loading ? (
            <p role="status" className="flex items-center gap-2 py-6 text-ui-sm text-ink-muted">
              <span className="ui-spinner" aria-hidden="true" />
              Searching for “{query.trim()}”…
            </p>
          ) : searchFailed ? (
            <div role="alert" className="text-center py-10 space-y-3">
              <p className="text-ui font-semibold text-ink">The search did not work</p>
              <Button size="sm" onClick={() => void doSearch(query, category)}>Try again</Button>
            </div>
          ) : searched && results.length === 0 ? (
            <div role="status" className="text-center py-10 space-y-1">
              <p className="text-ui font-semibold text-ink">Nothing found for “{query.trim()}”</p>
              <p className="text-caption text-ink-muted">Try other words or another source filter, or paste the page’s address under Web address.</p>
            </div>
          ) : results.length > 0 ? (
            <>
              <p className="sr-only" role="status">
                {results.length} {results.length === 1 ? 'result' : 'results'}
              </p>
              <ul className="rounded-md border border-line bg-surface divide-y divide-line" aria-label="Search results">
                {results.map((item) => {
                  const isSelected = selected.has(item.id);
                  const isEnqueuing = enqueuingId === item.id;
                  return (
                    <li
                      key={item.id}
                      className={`p-3 flex items-start gap-3 ${
                        isSelected ? 'bg-select-wash shadow-[inset_0.1875rem_0_0_rgb(var(--select-bar))]' : ''
                      }`}
                    >
                      <IconButton
                        icon={isSelected ? CheckSquare : Square}
                        size="sm"
                        label={`Select ${item.title}`}
                        pressed={isSelected}
                        onClick={() => toggleSelect(item.id)}
                      />
                      <div className="min-w-0 flex-1 space-y-1">
                        <h4 className={`text-ui-sm text-ink line-clamp-2 ${isSelected ? 'font-extrabold' : 'font-semibold'}`} title={item.title}>
                          {item.title}
                        </h4>
                        <p className="text-caption text-ink-muted truncate">
                          {[item.sourceSite, item.author, item.publishedDate].filter(Boolean).join(' · ')}
                        </p>
                        {item.snippet && <p className="text-caption text-ink-muted line-clamp-2">{item.snippet}</p>}
                      </div>
                      <div className="flex flex-wrap items-center justify-end gap-1 shrink-0">
                        <Button variant="quiet" size="sm" icon={Eye} onClick={() => setPreviewItem(item)}>
                          Preview
                        </Button>
                        <Button size="sm" icon={Plus} loading={isEnqueuing} onClick={() => void handleEnqueueSingle(item)}>
                          {isEnqueuing ? 'Adding…' : 'Add'}
                        </Button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </>
          ) : null}

          {selected.size > 0 && (
            <div
              className="fixed bottom-0 start-[var(--shell-main-left,0px)] end-0 z-30 border-t border-line-strong bg-surface px-6 py-3 flex flex-wrap items-center justify-between gap-3"
              role="region"
              aria-label="Selected sources"
            >
              <span className="text-ui-sm text-ink-muted" aria-live="polite">
                <strong className="text-ink">{selected.size}</strong> {selected.size === 1 ? 'source' : 'sources'} selected
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="quiet" onClick={clearSelection}>
                  Clear selection
                </Button>
                <Button variant="main" icon={BookmarkPlus} onClick={() => void handleEnqueueSelectedBatch()}>
                  Add {selected.size} as one dossier
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ── Web address ── */}
      {mode === 'url' && (
        <div className="max-w-xl space-y-4">
          <p className="text-ui-sm text-ink-muted">
            Paste the address of an article, documentation page, Wikipedia entry or paper. DunneLens fetches it first so you can check the title.
          </p>

          <div className="flex flex-wrap items-end gap-2">
            <Field label="Web address" className="flex-1 min-w-[14rem]" error={urlError || undefined}>
              <Input
                type="url"
                value={directUrl}
                onChange={(e) => setDirectUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && directUrl.trim()) void handleInspectUrl();
                }}
                placeholder="https://example.com/article"
                required
              />
            </Field>
            <Button
              variant={urlPreview ? 'outline' : 'main'}
              icon={Search}
              disabled={!directUrl.trim()}
              loading={inspectingUrl}
              onClick={() => void handleInspectUrl()}
            >
              {inspectingUrl ? 'Fetching…' : 'Fetch page'}
            </Button>
          </div>

          {urlPreview && (
            <Card as="section" aria-label="Fetched page" className="space-y-4">
              <p className="text-caption text-ink-muted">
                {urlPreview.metadata.siteName || 'Web page'} · {urlPreview.wordCount.toLocaleString()} words
              </p>

              <Field label="Title">
                <Input type="text" value={customTitle} onChange={(e) => setCustomTitle(e.target.value)} />
              </Field>

              {urlPreview.snippet && (
                <div>
                  <p className="flex items-center gap-1.5 text-caption font-semibold text-ink-muted">
                    <SourceText className="w-4 h-4" aria-hidden="true" />
                    Original text (opening)
                  </p>
                  <p className="mt-1 text-ui-sm text-ink font-reading leading-relaxed border-s-2 border-line-strong ps-3">{urlPreview.snippet}</p>
                </div>
              )}

              <div className="flex justify-end pt-1">
                <Button variant="main" icon={ImportTray} onClick={() => void handleEnqueueDirectUrl()}>
                  Add to library
                </Button>
              </div>
            </Card>
          )}
        </div>
      )}

      {/* ── Preview Modal ── */}
      <Modal
        open={previewItem !== null}
        onClose={() => setPreviewItem(null)}
        title={previewItem?.title ?? ''}
        description={previewItem?.sourceSite}
        size="lg"
        footer={
          previewItem && (
            <div className="flex items-center gap-2">
              <Button
                variant="main"
                icon={ImportTray}
                onClick={() => {
                  if (previewItem) {
                    void handleEnqueueSingle(previewItem);
                    setPreviewItem(null);
                  }
                }}
              >
                Add to library
              </Button>

              <a
                href={safeHttpUrl(previewItem.url)}
                target="_blank"
                rel="noopener noreferrer"
                className="ui-btn"
                data-variant="outline"
                data-size="md"
              >
                <ExternalLink aria-hidden="true" strokeWidth={2} />
                <span>Open the page</span>
              </a>
            </div>
          )
        }
      >
        {previewItem && (
          <div className="flex flex-col gap-3 text-ui-sm text-ink">
            <div className="flex items-center gap-2 text-caption text-ink-muted">
              <span>{previewItem.sourceSite}</span>
              {previewItem.author && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{previewItem.author}</span>
                </>
              )}
              {previewItem.publishedDate && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{previewItem.publishedDate}</span>
                </>
              )}
            </div>
            <p className="leading-relaxed text-ink">{previewItem.snippet || 'This source gives no summary.'}</p>
            <a
              href={safeHttpUrl(previewItem.url)}
              target="_blank"
              rel="noopener noreferrer"
              className="text-caption text-accent-ink underline break-all"
            >
              {previewItem.url}
            </a>
          </div>
        )}
      </Modal>
    </div>
  );
}

export default WebImportTab;
