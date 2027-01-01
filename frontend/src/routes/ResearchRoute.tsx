import { useState, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Search,
  AlertCircle,
  RotateCw,
  Research,
  SourceText,
  Dossier,
  ImportTray,
} from '@/components/ui/icons';
import { apiClient } from '../api/client';
import { Book, RawBook, normalizeBook } from '../types/domain';
import { FilterChips, FilterOption } from '../components/library/FilterChips';
import { SearchField } from '../components/shared/SearchField';
import { EmptyState } from '../components/shared/EmptyState';
import { Badge, Button, Card, ListRow } from '../components/ui';
import { useArchivedBooks } from '../components/library/ArchivedBooksSection';

interface BooksApiResponse {
  books: RawBook[];
}

export function ResearchRoute() {
  const navigate = useNavigate();
  const [searchQuery, setSearchQuery] = useState('');
  const [formatFilter, setFormatFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState('all');

  // Fetch all source items from Research endpoint
  const {
    data: sources = [],
    isLoading: isSourcesLoading,
    isError: isSourcesError,
    error: sourcesError,
    refetch: refetchSources,
  } = useQuery<Book[], Error>({
    queryKey: ['sources'],
    queryFn: async () => {
      const res = await apiClient<BooksApiResponse>('/api/books/sources');
      return (res.books || []).map(normalizeBook);
    },
  });

  // Fetch Library books to identify synthesized books vs unsynthesized sources
  const {
    data: libraryIds = new Set<string>(),
    isLoading: isLibraryLoading,
    refetch: refetchLibrary,
  } = useQuery<Set<string>, Error>({
    queryKey: ['library-book-ids'],
    queryFn: async () => {
      const res = await apiClient<BooksApiResponse>('/api/books');
      return new Set((res.books || []).map((b) => b.id));
    },
  });

  const isLoading = isSourcesLoading || isLibraryLoading;

  // No sources is not always a fresh install: Library books can have had their original text
  // deleted, and deleted books stay listed under Archived books.
  const noSources = !isLoading && !isSourcesError && sources.length === 0;
  const archivedCount = useArchivedBooks(noSources).length;
  const libraryOnlyCount = noSources ? libraryIds.size : 0;
  const elsewhere = libraryOnlyCount + archivedCount > 0;
  const emptyBody = useMemo(() => {
    const keeps = 'Research keeps the original text of everything you import, word for word.';
    const importLine = 'Import a file or a web page, or paste text to start a dossier.';
    if (!elsewhere) return `${keeps} Nothing has been imported on this computer yet. ${importLine}`;
    const parts: string[] = [keeps];
    if (libraryOnlyCount > 0) {
      parts.push(
        libraryOnlyCount === 1
          ? 'One book is in the Library without its original text, which was deleted.'
          : `${libraryOnlyCount} books are in the Library without their original text, which was deleted.`,
      );
    }
    if (archivedCount > 0) {
      parts.push(
        archivedCount === 1
          ? 'One book you deleted is listed under Archived books, at the foot of the Library.'
          : `${archivedCount} books you deleted are listed under Archived books, at the foot of the Library.`,
      );
    }
    parts.push(importLine);
    return parts.join(' ');
  }, [elsewhere, libraryOnlyCount, archivedCount]);

  // Format filter options
  const formatOptions: FilterOption[] = useMemo(() => {
    const total = sources.length;
    const pdfs = sources.filter((s) => s.sourceFormat === 'pdf').length;
    const epubs = sources.filter((s) => s.sourceFormat === 'epub').length;
    const web = sources.filter((s) => s.sourceFormat === 'web' || s.sourceSite).length;
    const text = sources.filter((s) => s.sourceFormat === 'paste' || s.sourceFormat === 'text').length;

    return [
      { value: 'all', label: 'All formats', count: total },
      { value: 'pdf', label: 'PDF', count: pdfs },
      { value: 'epub', label: 'EPUB', count: epubs },
      { value: 'web', label: 'Web', count: web },
      { value: 'paste', label: 'Pasted or text', count: text },
    ];
  }, [sources]);

  // Source type filter options
  const typeOptions: FilterOption[] = useMemo(() => {
    const dossiers = sources.filter(
      (s) => s.sourceSite === 'Multi-Source Dossier' || s.id.startsWith('book-dossier-')
    ).length;
    const single = sources.length - dossiers;

    return [
      { value: 'all', label: 'All types', count: sources.length },
      { value: 'dossier', label: 'Dossiers', count: dossiers },
      { value: 'single', label: 'Single sources', count: single },
    ];
  }, [sources]);

  // Filtered source list
  const filteredSources = useMemo(() => {
    let list = sources;

    // Filter by format
    if (formatFilter !== 'all') {
      if (formatFilter === 'web') {
        list = list.filter((s) => s.sourceFormat === 'web' || s.sourceSite);
      } else if (formatFilter === 'paste') {
        list = list.filter((s) => s.sourceFormat === 'paste' || s.sourceFormat === 'text');
      } else {
        list = list.filter((s) => s.sourceFormat === formatFilter);
      }
    }

    // Filter by type
    if (typeFilter !== 'all') {
      if (typeFilter === 'dossier') {
        list = list.filter(
          (s) => s.sourceSite === 'Multi-Source Dossier' || s.id.startsWith('book-dossier-')
        );
      } else {
        list = list.filter(
          (s) => s.sourceSite !== 'Multi-Source Dossier' && !s.id.startsWith('book-dossier-')
        );
      }
    }

    // Filter by search query
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      list = list.filter(
        (s) =>
          s.title.toLowerCase().includes(q) ||
          (s.author && s.author.toLowerCase().includes(q)) ||
          (s.sourceSite && s.sourceSite.toLowerCase().includes(q))
      );
    }

    return list;
  }, [sources, formatFilter, typeFilter, searchQuery]);

  // Group into dossiers vs single items
  const { dossiers, singleSources } = useMemo(() => {
    const d: Book[] = [];
    const s: Book[] = [];
    for (const item of filteredSources) {
      if (item.sourceSite === 'Multi-Source Dossier' || item.id.startsWith('book-dossier-')) {
        d.push(item);
      } else {
        s.push(item);
      }
    }
    return { dossiers: d, singleSources: s };
  }, [filteredSources]);

  const filtersActive = formatFilter !== 'all' || typeFilter !== 'all' || searchQuery.trim() !== '';
  const totalDossiers = typeOptions[1].count;

  const handleClearFilters = () => {
    setSearchQuery('');
    setFormatFilter('all');
    setTypeFilter('all');
  };

  return (
    <div className="space-y-6">
      {/* Page header. The view's one raised action, Import, is in the band. */}
      <div>
        <h1 className="font-head text-h1 font-extrabold text-ink tracking-tight flex items-center gap-2.5">
          <Research className="w-7 h-7 text-ink-muted" />
          <span>Research</span>
        </h1>
        <p className="text-ui text-ink-muted mt-1" aria-live="polite">
          {isLoading
            ? 'Loading your sources…'
            : `${sources.length} ${sources.length === 1 ? 'source' : 'sources'}, kept as the original text`}
        </p>
      </div>

      {/* Search and filters */}
      {sources.length > 0 && (
        <div className="space-y-3 pt-2">
          <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
            <SearchField
              value={searchQuery}
              onChange={setSearchQuery}
              placeholder="Search title, author or site…"
            />

            <div className="flex flex-wrap items-center gap-2">
              <FilterChips
                options={formatOptions}
                value={formatFilter}
                onChange={(val) => setFormatFilter(val as string)}
              />
              <FilterChips
                options={typeOptions}
                value={typeFilter}
                onChange={(val) => setTypeFilter(val as string)}
              />
            </div>
          </div>
        </div>
      )}

      {/* No filter is ever silent: say what is hidden, with the way back. */}
      {filtersActive && sources.length > 0 && (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-ui-sm text-ink-muted" role="status">
          <span>
            Showing <strong className="text-ink">{filteredSources.length}</strong> of {sources.length}.{' '}
            {sources.length - filteredSources.length > 0
              ? `${sources.length - filteredSources.length} hidden by the search and filters.`
              : 'Nothing is hidden.'}
          </span>
          <Button variant="quiet" size="sm" onClick={handleClearFilters}>Show all sources</Button>
        </p>
      )}

      {/* Error state */}
      {isSourcesError && (
        <div className="rounded-md border border-err/30 bg-err/10 p-5 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <AlertCircle className="w-5 h-5 text-err shrink-0" />
            <div>
              <p className="text-ui-sm font-semibold text-ink">Couldn't load your sources</p>
              <p className="text-caption text-ink-muted">
                {sourcesError?.message || 'The library service did not answer. Check that DunneLens is still running, then try again.'}
              </p>
            </div>
          </div>
          <Button
            size="sm"
            icon={RotateCw}
            className="shrink-0"
            onClick={() => {
              refetchSources();
              refetchLibrary();
            }}
          >
            Retry
          </Button>
        </div>
      )}

      {isLoading && (
        <p role="status" className="text-ui-sm text-ink-muted">Loading your sources…</p>
      )}

      {/* Empty state */}
      {!isLoading && !isSourcesError && sources.length === 0 && (
        <EmptyState
          icon={SourceText}
          title={elsewhere ? 'No sources in Research' : 'No sources yet'}
          body={emptyBody}
          action={{
            label: 'Import a source',
            icon: ImportTray,
            onClick: () => navigate('/import'),
          }}
        />
      )}

      {/* No search matches */}
      {!isLoading && sources.length > 0 && filteredSources.length === 0 && (
        <EmptyState
          icon={Search}
          title="No sources match"
          body={
            searchQuery.trim()
              ? `None of your ${sources.length} sources match "${searchQuery}" with the current filters.`
              : `None of your ${sources.length} sources match the current filters.`
          }
          action={{
            label: 'Clear search and filters',
            onClick: handleClearFilters,
          }}
        />
      )}

      {/* Dossiers and single sources */}
      {!isLoading && filteredSources.length > 0 && (
        <div className="space-y-8">
          {dossiers.length > 0 && (
            <section aria-labelledby="research-dossiers" className="space-y-2">
              <h2 id="research-dossiers" className="text-ui font-semibold text-ink flex items-center gap-2">
                <Dossier className="w-5 h-5 text-ink-muted" />
                <span>Dossiers ({dossiers.length})</span>
              </h2>
              <SourceList
                items={dossiers}
                libraryIds={libraryIds}
                label="Dossiers"
              />
            </section>
          )}

          {singleSources.length > 0 && (
            <section aria-labelledby="research-sources" className="space-y-2">
              <h2 id="research-sources" className="text-ui font-semibold text-ink flex items-center gap-2">
                <SourceText className="w-5 h-5 text-ink-muted" />
                <span>Sources ({singleSources.length})</span>
              </h2>
              <SourceList
                items={singleSources}
                libraryIds={libraryIds}
                label="Sources"
              />
            </section>
          )}

          {/* A blank section says why: no dossier exists yet, and how to make one. */}
          {totalDossiers === 0 && typeFilter === 'all' && (
            <Card as="section" aria-labelledby="research-no-dossiers" className="flex items-start gap-3">
              <Dossier className="w-5 h-5 text-ink-muted shrink-0 mt-0.5" />
              <div className="space-y-1">
                <h2 id="research-no-dossiers" className="text-ui font-semibold text-ink">No dossiers yet</h2>
                <p className="text-ui-sm text-ink-muted">
                  A dossier gathers several sources on one topic into one Lens Reading. To start one, paste text on
                  the Import page and choose a new dossier.
                </p>
                <Button variant="quiet" size="sm" icon={ImportTray} className="-ms-2" onClick={() => navigate('/import')}>
                  Go to Import
                </Button>
              </div>
            </Card>
          )}
        </div>
      )}
    </div>
  );
}

function isDossierItem(book: Book): boolean {
  return book.sourceSite === 'Multi-Source Dossier' || book.id.startsWith('book-dossier-');
}

interface SourceListProps {
  items: Book[];
  libraryIds: Set<string>;
  label: string;
}

/** Sources and dossiers as rows: each opens the original text in the Research viewer. */
function SourceList({ items, libraryIds, label }: SourceListProps) {
  return (
    <ul className="space-y-1" aria-label={label}>
      {items.map((book) => {
        const isDossier = isDossierItem(book);
        const isSynthesized = libraryIds instanceof Set ? libraryIds.has(book.id) : false;
        const parts = isDossier ? `${book.chapterCount} ${book.chapterCount === 1 ? 'source' : 'sources'}` : `${book.chapterCount} ${book.chapterCount === 1 ? 'chapter' : 'chapters'}`;
        const meta = [
          !isDossier && book.author ? book.author : null,
          book.sourceFormat && !isDossier ? book.sourceFormat.toUpperCase() : null,
          book.sourceSite && !isDossier ? book.sourceSite : null,
          parts,
          book.wordCount && book.wordCount > 0 ? `${book.wordCount.toLocaleString()} words` : null,
        ]
          .filter(Boolean)
          .join(' · ');
        return (
          <li key={book.id}>
            <ListRow
              to={`/research/${book.id}`}
              icon={isDossier ? Dossier : SourceText}
              title={book.title}
              meta={meta}
              end={isSynthesized ? null : <Badge tone="warn">No Lens Reading yet</Badge>}
            />
          </li>
        );
      })}
    </ul>
  );
}

export default ResearchRoute;
